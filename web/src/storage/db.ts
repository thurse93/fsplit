import { openDB, type DBSchema, type IDBPDatabase, type IDBPObjectStore } from 'idb';
import type { EncryptedEventEnvelope } from '../crypto';
import {
  DB_NAME,
  DB_VERSION,
  StorageError,
  type AcceptedServerEvent,
  type AppStateKey,
  type AppStateRecord,
  type GroupMetadataPatch,
  type GroupRecord,
  type GroupSummary,
  type StoredConfirmedEvent,
  type StoredGroupProjection,
  type StoredGroupStatus,
  type StoredOutboxEvent,
  type StoredStagedEvent,
  type StoredStageMarker,
} from './types';

interface FsplitDBSchema extends DBSchema {
  groups: {
    key: string;
    value: GroupRecord;
  };
  events: {
    key: [string, number];
    value: StoredConfirmedEvent;
  };
  stagedEvents: {
    key: [string, number];
    value: StoredStagedEvent | StoredStageMarker;
  };
  outbox: {
    key: [string, number];
    value: StoredOutboxEvent;
  };
  projections: {
    key: string;
    value: StoredGroupProjection;
  };
  appState: {
    key: AppStateKey;
    value: AppStateRecord;
  };
}

function groupSeqRange(groupId: string): IDBKeyRange {
  return IDBKeyRange.bound([groupId, 0], [groupId, Number.MAX_SAFE_INTEGER]);
}

function groupSeqAfterRange(groupId: string, afterSeq: number): IDBKeyRange {
  if (afterSeq < 0) {
    return groupSeqRange(groupId);
  }
  return IDBKeyRange.bound([groupId, afterSeq], [groupId, Number.MAX_SAFE_INTEGER], true, false);
}

function stagedSeqRange(stageId: string): IDBKeyRange {
  return IDBKeyRange.bound([stageId, 0], [stageId, Number.MAX_SAFE_INTEGER]);
}

function stageLockName(dbName: string, stageId: string): string {
  return `fsplit:stage:${JSON.stringify([dbName, stageId])}`;
}

function getWebLocks(): LockManager | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.locks;
}

function isStageMarker(record: StoredStagedEvent | StoredStageMarker): record is StoredStageMarker {
  return 'kind' in record && record.kind === 'stage';
}

async function assertStageActive<StoreNames extends FsplitStoreName[]>(
  stagedEvents: IDBPObjectStore<FsplitDBSchema, StoreNames, 'stagedEvents', 'readwrite'>,
  stageId: string,
  groupId: string,
): Promise<void> {
  const marker = await stagedEvents.get([stageId, 0]);
  if (!marker || !isStageMarker(marker) || marker.groupId !== groupId || marker.invalidated) {
    throw new StaleSyncError();
  }
}

type FsplitStoreName = 'groups' | 'events' | 'stagedEvents' | 'outbox' | 'projections' | 'appState';

async function transferStagedEvents<StoreNames extends FsplitStoreName[]>(
  stagedEvents: IDBPObjectStore<FsplitDBSchema, StoreNames, 'stagedEvents', 'readwrite'>,
  events: IDBPObjectStore<FsplitDBSchema, StoreNames, 'events', 'readwrite'>,
  stageId: string,
  groupId: string,
): Promise<void> {
  let cursor = await stagedEvents.openCursor(stagedSeqRange(stageId));
  while (cursor) {
    const staged = cursor.value;
    if (staged.groupId !== groupId) {
      throw new Error('Staged event belongs to a different group.');
    }
    if (isStageMarker(staged)) {
      await cursor.delete();
      cursor = await cursor.continue();
      continue;
    }
    const event: StoredConfirmedEvent = {
      groupId: staged.groupId,
      seq: staged.seq,
      seqMark: staged.seqMark,
      eventId: staged.eventId,
      v: staged.v,
      iv: staged.iv,
      payload: staged.payload,
    };
    await events.put(event);
    await cursor.delete();
    cursor = await cursor.continue();
  }
}

/**
 * Advances lastSyncedSeq only across a contiguous confirmed sequence prefix
 * starting at prevLastSyncedSeq so gaps from concurrent remote writes are never skipped.
 */
function advanceContiguousSeq(prevLastSyncedSeq: number, confirmedSeqs: readonly number[]): number {
  if (confirmedSeqs.length === 0) {
    return prevLastSyncedSeq;
  }

  const seqSet = new Set(confirmedSeqs);
  let nextSeq = prevLastSyncedSeq;
  while (seqSet.has(nextSeq + 1)) {
    nextSeq += 1;
  }
  return nextSeq;
}

/** Server activity only moves forward, so a late write from another tab cannot rewind it. */
function latestActivity(previous: number | null, next: number | null): number | null {
  if (previous === null || next === null) {
    return next ?? previous;
  }
  return Math.max(previous, next);
}

function applyMetadataPatch(existing: GroupRecord, patch: GroupMetadataPatch): GroupRecord {
  const next: {
    groupId: string;
    secret: string;
    status: StoredGroupStatus;
    lastSyncedSeq: number;
    knownSeq?: number;
    knownSeqMark?: string;
    historyGeneration?: number;
    rebuildRequired?: boolean;
    rebuildPreviousLastSyncedSeq?: number;
    serverLimitReached?: boolean;
    blockedBatchEventIds?: readonly string[];
    historyResetDiscardedCount?: number;
    lastActivityAt: number | null;
    cachedName: string;
    cachedCurrency: string;
    lastOpenedAt: number;
    selfParticipantId?: string;
  } = {
    groupId: existing.groupId,
    secret: existing.secret,
    status: patch.status ?? existing.status,
    lastSyncedSeq: patch.lastSyncedSeq ?? existing.lastSyncedSeq,
    ...(existing.knownSeq !== undefined ? { knownSeq: existing.knownSeq } : {}),
    ...(existing.knownSeqMark !== undefined ? { knownSeqMark: existing.knownSeqMark } : {}),
    ...(existing.historyGeneration !== undefined
      ? { historyGeneration: existing.historyGeneration }
      : {}),
    ...(existing.rebuildRequired !== undefined
      ? { rebuildRequired: existing.rebuildRequired }
      : {}),
    ...(existing.rebuildPreviousLastSyncedSeq !== undefined
      ? { rebuildPreviousLastSyncedSeq: existing.rebuildPreviousLastSyncedSeq }
      : {}),
    ...(patch.serverLimitReached !== undefined
      ? { serverLimitReached: patch.serverLimitReached }
      : existing.serverLimitReached !== undefined
        ? { serverLimitReached: existing.serverLimitReached }
        : {}),
    ...(existing.historyResetDiscardedCount !== undefined
      ? { historyResetDiscardedCount: existing.historyResetDiscardedCount }
      : {}),
    ...(existing.blockedBatchEventIds !== undefined
      ? { blockedBatchEventIds: existing.blockedBatchEventIds }
      : {}),
    lastActivityAt: latestActivity(existing.lastActivityAt, patch.lastActivityAt ?? null),
    cachedName: patch.cachedName ?? existing.cachedName,
    cachedCurrency: patch.cachedCurrency ?? existing.cachedCurrency,
    lastOpenedAt: patch.lastOpenedAt ?? existing.lastOpenedAt,
  };

  if (patch.selfParticipantId === undefined) {
    if (existing.selfParticipantId !== undefined) {
      next.selfParticipantId = existing.selfParticipantId;
    }
  } else if (patch.selfParticipantId !== null) {
    next.selfParticipantId = patch.selfParticipantId;
  }

  return next;
}

export interface CommitPushedEventsResult {
  readonly lastSyncedSeq: number;
  readonly committedCount: number;
}

export interface HistoryRebuildState {
  readonly generation: number;
  readonly discardedOutboxCount: number;
}

export interface HistoryRebuildInput {
  readonly stageId: string;
  readonly lastSyncedSeq: number;
  readonly lastSeqMark?: string;
  readonly lastActivityAt: number;
  readonly serverLimitReached: boolean;
  readonly cachedName: string;
  readonly cachedCurrency: string;
  readonly projection: StoredGroupProjection;
  readonly selfParticipantId: string | null;
}

export class StaleSyncError extends Error {
  constructor() {
    super('Operation belongs to an outdated group history.');
    this.name = 'StaleSyncError';
  }
}

/**
 * IndexedDB persistence repository for fsplit groups, confirmed event logs,
 * unsynced offline outbox events, incremental confirmed projection snapshots,
 * and local app state.
 */
export class FsplitStorage {
  private readonly db: IDBPDatabase<FsplitDBSchema>;
  private readonly pendingStageCleanup = new Map<string, AbortController>();
  private closed = false;

  constructor(db: IDBPDatabase<FsplitDBSchema>) {
    this.db = db;
  }

  close(): void {
    this.closed = true;
    for (const controller of this.pendingStageCleanup.values()) {
      controller.abort();
    }
    this.db.close();
  }

  async getGroup(groupId: string): Promise<GroupRecord | undefined> {
    return this.db.get('groups', groupId);
  }

  async getKnownPosition(
    groupId: string,
  ): Promise<{ readonly seq: number; readonly seqMark?: string } | undefined> {
    const group = await this.getGroup(groupId);
    if (!group) {
      return undefined;
    }

    const seq = Math.max(group.lastSyncedSeq, group.knownSeq ?? 0);
    if (seq === 0) {
      return { seq: 0 };
    }
    if (seq === group.knownSeq && group.knownSeqMark) {
      return { seq, seqMark: group.knownSeqMark };
    }

    const event = await this.db.get('events', [groupId, seq]);
    return event ? { seq, seqMark: event.seqMark } : { seq };
  }

  /**
   * Lists all locally stored groups ordered by lastOpenedAt descending,
   * with groupId ascending as deterministic tie-breaker.
   */
  async listGroups(): Promise<GroupRecord[]> {
    const groups = await this.db.getAll('groups');
    return groups.sort((a, b) => {
      if (b.lastOpenedAt !== a.lastOpenedAt) {
        return b.lastOpenedAt - a.lastOpenedAt;
      }
      return a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0;
    });
  }

  /**
   * Lists all locally stored groups together with their pending outbox counts.
   */
  async listGroupSummaries(): Promise<GroupSummary[]> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readonly');
    const [groups, allOutbox] = await Promise.all([
      tx.objectStore('groups').getAll(),
      tx.objectStore('outbox').getAll(),
    ]);
    await tx.done;

    const counts = new Map<string, number>();
    for (const item of allOutbox) {
      counts.set(item.groupId, (counts.get(item.groupId) ?? 0) + 1);
    }

    return groups
      .sort((a, b) => {
        if (b.lastOpenedAt !== a.lastOpenedAt) {
          return b.lastOpenedAt - a.lastOpenedAt;
        }
        return a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0;
      })
      .map((group) => ({
        ...group,
        pendingCount: counts.get(group.groupId) ?? 0,
      }));
  }

  async putGroup(record: GroupRecord): Promise<void> {
    await this.db.put('groups', record);
  }

  /**
   * Atomically inserts a batch of new groups, skipping records that already exist
   * or are duplicated within the batch.
   */
  async importGroups(
    records: readonly GroupRecord[],
  ): Promise<{ readonly importedGroupIds: readonly string[]; readonly skippedCount: number }> {
    const tx = this.db.transaction('groups', 'readwrite');
    const store = tx.objectStore('groups');
    const seen = new Set<string>();
    const importedGroupIds: string[] = [];
    let skippedCount = 0;

    for (const record of records) {
      if (seen.has(record.groupId)) {
        skippedCount += 1;
        continue;
      }
      seen.add(record.groupId);

      const existing = await store.get(record.groupId);
      if (existing) {
        skippedCount += 1;
        continue;
      }

      await store.put(record);
      importedGroupIds.push(record.groupId);
    }

    await tx.done;
    return { importedGroupIds, skippedCount };
  }

  async updateGroup(groupId: string, patch: GroupMetadataPatch): Promise<GroupRecord | undefined> {
    const tx = this.db.transaction('groups', 'readwrite');
    const store = tx.objectStore('groups');
    const existing = await store.get(groupId);
    if (!existing) {
      await tx.done;
      return undefined;
    }

    const updated = applyMetadataPatch(existing, patch);
    await store.put(updated);
    await tx.done;
    return updated;
  }

  /**
   * Atomically creates a new local_pending group and enqueues its initial encrypted events.
   */
  async createLocalGroup(
    record: GroupRecord,
    initialOutboxEvents: readonly EncryptedEventEnvelope[],
  ): Promise<StoredOutboxEvent[]> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const outboxStore = tx.objectStore('outbox');

    const existing = await groupStore.get(record.groupId);
    if (existing) {
      await tx.done;
      throw new StorageError('group_already_exists', `Group ${record.groupId} already exists`);
    }

    const writes: Promise<unknown>[] = [groupStore.put(record)];
    const stored: StoredOutboxEvent[] = [];

    for (let i = 0; i < initialOutboxEvents.length; i += 1) {
      const envelope = initialOutboxEvents[i];
      if (!envelope) continue;
      const item: StoredOutboxEvent = {
        groupId: record.groupId,
        localOrder: i + 1,
        eventId: envelope.eventId,
        v: envelope.v,
        iv: envelope.iv,
        payload: envelope.payload,
      };
      writes.push(outboxStore.put(item));
      stored.push(item);
    }

    await Promise.all(writes);
    await tx.done;
    return stored;
  }

  /**
   * Persists a newly opened remote group and its confirmed history. A concurrently created
   * cursor-zero import can be initialized safely without discarding its outbox, while any
   * group with local history or a different lifecycle wins over the stale link-open response.
   */
  async saveOpenedRemoteGroup(
    group: GroupRecord,
    stageId: string,
    initialProjection?: StoredGroupProjection,
    expectedExistingGeneration?: number,
  ): Promise<GroupRecord> {
    const tx = this.db.transaction(
      ['groups', 'events', 'outbox', 'projections', 'stagedEvents'],
      'readwrite',
    );
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');
    const projectionsStore = tx.objectStore('projections');
    const stagedEventsStore = tx.objectStore('stagedEvents');

    await assertStageActive(stagedEventsStore, stageId, group.groupId);
    const existing = await groupStore.get(group.groupId);
    if (
      expectedExistingGeneration !== undefined &&
      (!existing || (existing.historyGeneration ?? 0) !== expectedExistingGeneration)
    ) {
      await tx.done;
      throw new StaleSyncError();
    }
    if (existing) {
      const eventCount = await eventsStore.count(groupSeqRange(group.groupId));
      if (
        existing.status !== 'active' ||
        existing.lastSyncedSeq > 0 ||
        eventCount > 0 ||
        existing.rebuildRequired
      ) {
        const updated = {
          ...existing,
          lastOpenedAt: Math.max(existing.lastOpenedAt, group.lastOpenedAt),
        };
        await Promise.all([
          groupStore.put(updated),
          stagedEventsStore.delete(stagedSeqRange(stageId)),
        ]);
        await tx.done;
        return updated;
      }
    }

    let merged: GroupRecord = existing
      ? {
          ...existing,
          ...group,
          lastOpenedAt: Math.max(existing.lastOpenedAt, group.lastOpenedAt),
          lastActivityAt: latestActivity(existing.lastActivityAt, group.lastActivityAt),
          ...(group.selfParticipantId !== undefined
            ? { selfParticipantId: group.selfParticipantId }
            : existing.selfParticipantId !== undefined
              ? { selfParticipantId: existing.selfParticipantId }
              : {}),
        }
      : group;

    if (merged.lastSyncedSeq > 0) {
      const finalStagedEvent = await stagedEventsStore.get([stageId, merged.lastSyncedSeq]);
      if (
        !finalStagedEvent ||
        isStageMarker(finalStagedEvent) ||
        finalStagedEvent.groupId !== merged.groupId ||
        (merged.knownSeqMark !== undefined && finalStagedEvent.seqMark !== merged.knownSeqMark)
      ) {
        await tx.done;
        throw new Error('Cannot save opened group without its final staged event.');
      }
      if (merged.knownSeq === undefined || merged.knownSeqMark === undefined) {
        merged = {
          ...merged,
          knownSeq: merged.knownSeq ?? merged.lastSyncedSeq,
          knownSeqMark: finalStagedEvent.seqMark,
        };
      }
    }

    const writes: Promise<unknown>[] = [groupStore.put(merged)];

    const shouldPutProjection =
      initialProjection !== undefined &&
      initialProjection.groupId === group.groupId &&
      initialProjection.projectedSeq <= merged.lastSyncedSeq;

    if (shouldPutProjection && initialProjection) {
      writes.push(projectionsStore.put(initialProjection));
    }

    await Promise.all(writes);
    await transferStagedEvents(stagedEventsStore, eventsStore, stageId, group.groupId);
    await tx.done;

    return merged;
  }

  async stageConfirmedEvents(
    stageId: string,
    groupId: string,
    events: readonly StoredConfirmedEvent[],
  ): Promise<void> {
    if (events.length === 0) {
      return;
    }
    if (events.some((event) => event.groupId !== groupId)) {
      throw new Error('Cannot stage an event for a different group.');
    }
    if (events.some((event) => !Number.isSafeInteger(event.seq) || event.seq < 1)) {
      throw new Error('Cannot stage an event without a valid sequence.');
    }

    const tx = this.db.transaction('stagedEvents', 'readwrite');
    const store = tx.objectStore('stagedEvents');
    await assertStageActive(store, stageId, groupId);
    const writes: Promise<unknown>[] = [];
    for (const event of events) {
      writes.push(store.put({ ...event, stageId }));
    }
    await Promise.all(writes);
    await tx.done;
  }

  async discardStagedEvents(stageId: string): Promise<void> {
    await this.db.delete('stagedEvents', stagedSeqRange(stageId));
  }

  async beginStaging(stageId: string, groupId: string): Promise<void> {
    const marker: StoredStageMarker = {
      kind: 'stage',
      stageId,
      groupId,
      seq: 0,
      invalidated: false,
    };
    await this.db.add('stagedEvents', marker);
  }

  async withHistoryStage<T>(
    stageId: string,
    groupId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const locks = getWebLocks();
    if (!locks) {
      throw new StorageError(
        'locks_unsupported',
        'Web Locks are required to safely build group histories.',
      );
    }

    return locks.request(stageLockName(this.db.name, stageId), async () => {
      await this.beginStaging(stageId, groupId);
      try {
        await this.discardAbandonedStages(undefined, stageId);
        return await operation();
      } finally {
        await this.discardStagedEvents(stageId);
      }
    });
  }

  async withGroupPushLock<T>(groupId: string, operation: () => Promise<T>): Promise<T> {
    const locks = getWebLocks();
    if (!locks) {
      throw new StorageError('locks_unsupported', 'Web Locks are required to safely push events.');
    }
    return locks.request(`fsplit:push:${JSON.stringify([this.db.name, groupId])}`, operation);
  }

  async discardAbandonedStages(groupId?: string, excludeStageId?: string): Promise<void> {
    const locks = getWebLocks();
    if (!locks) {
      throw new StorageError(
        'locks_unsupported',
        'Web Locks are required to safely clean up group histories.',
      );
    }
    const tx = this.db.transaction('stagedEvents', 'readonly');
    let cursor = await tx.store.openCursor();
    const stages: string[] = [];
    while (cursor) {
      const { stageId, groupId: stagedGroupId, seq } = cursor.value;
      if (stageId !== excludeStageId && (groupId === undefined || stagedGroupId === groupId)) {
        stages.push(stageId);
      }
      cursor =
        seq < Number.MAX_SAFE_INTEGER
          ? await cursor.continue([stageId, Number.MAX_SAFE_INTEGER])
          : await cursor.continue();
      if (cursor?.value.stageId === stageId) {
        cursor = await cursor.continue();
      }
    }
    await tx.done;

    for (const stageId of stages) {
      if (this.pendingStageCleanup.has(stageId)) {
        continue;
      }
      const acquired = await locks.request(
        stageLockName(this.db.name, stageId),
        { ifAvailable: true },
        async (lock) => {
          if (lock) {
            await this.discardStagedEvents(stageId);
            return true;
          }
          return false;
        },
      );
      if (!acquired && !this.closed && !this.pendingStageCleanup.has(stageId)) {
        const controller = new AbortController();
        this.pendingStageCleanup.set(stageId, controller);
        void locks
          .request(
            stageLockName(this.db.name, stageId),
            { signal: controller.signal },
            async () => {
              if (!this.closed) {
                await this.discardStagedEvents(stageId);
              }
            },
          )
          .catch((error: unknown) => {
            if (!controller.signal.aborted) {
              console.error('Could not clean up an abandoned history stage.', error);
            }
          })
          .finally(() => {
            this.pendingStageCleanup.delete(stageId);
          });
      }
    }
  }

  /**
   * Atomically removes a group, its confirmed and outbox events, and its cached
   * projection snapshot from local storage.
   */
  async deleteGroup(groupId: string): Promise<void> {
    const tx = this.db.transaction(
      ['groups', 'events', 'outbox', 'projections', 'stagedEvents'],
      'readwrite',
    );
    const range = groupSeqRange(groupId);
    let cursor = await tx.objectStore('stagedEvents').openCursor();
    while (cursor) {
      const stage = cursor.value;
      if (isStageMarker(stage) && stage.groupId === groupId && !stage.invalidated) {
        await cursor.update({ ...stage, invalidated: true });
      }
      cursor =
        stage.seq < Number.MAX_SAFE_INTEGER
          ? await cursor.continue([stage.stageId, Number.MAX_SAFE_INTEGER])
          : await cursor.continue();
      if (cursor?.value.stageId === stage.stageId) {
        cursor = await cursor.continue();
      }
    }
    await Promise.all([
      tx.objectStore('groups').delete(groupId),
      tx.objectStore('events').delete(range),
      tx.objectStore('outbox').delete(range),
      tx.objectStore('projections').delete(groupId),
    ]);
    await tx.done;
    if (getWebLocks()) {
      await this.discardAbandonedStages(groupId);
    }
  }

  async listConfirmedEvents(groupId: string): Promise<StoredConfirmedEvent[]> {
    return this.db.getAll('events', groupSeqRange(groupId));
  }

  async listConfirmedEventsAfter(
    groupId: string,
    afterSeq: number,
  ): Promise<StoredConfirmedEvent[]> {
    if (afterSeq >= Number.MAX_SAFE_INTEGER) {
      return [];
    }
    return this.db.getAll('events', groupSeqAfterRange(groupId, afterSeq));
  }

  async listOutboxEvents(groupId: string): Promise<StoredOutboxEvent[]> {
    return this.db.getAll('outbox', groupSeqRange(groupId));
  }

  async getOutboxForHistory(
    groupId: string,
    generation: number,
  ): Promise<{
    readonly events: StoredOutboxEvent[];
    readonly blockedBatchEventIds: readonly string[];
  }> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readonly');
    const group = await tx.objectStore('groups').get(groupId);
    if (!group || group.rebuildRequired || (group.historyGeneration ?? 0) !== generation) {
      await tx.done;
      throw new StaleSyncError();
    }
    const events = await tx.objectStore('outbox').getAll(groupSeqRange(groupId));
    await tx.done;
    return { events, blockedBatchEventIds: group.blockedBatchEventIds ?? [] };
  }

  async markBatchBlocked(
    groupId: string,
    generation: number,
    batch: readonly StoredOutboxEvent[],
  ): Promise<void> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readwrite');
    const groups = tx.objectStore('groups');
    const group = await groups.get(groupId);
    if (!group || group.rebuildRequired || (group.historyGeneration ?? 0) !== generation) {
      await tx.done;
      throw new StaleSyncError();
    }
    const outbox = tx.objectStore('outbox');
    const current = await Promise.all(batch.map((item) => outbox.get([groupId, item.localOrder])));
    const ids = batch.map((item) => item.eventId);
    if (
      batch.length === 0 ||
      current.some((item, index) => item?.eventId !== ids[index]) ||
      (group.blockedBatchEventIds?.length &&
        (group.blockedBatchEventIds.length !== ids.length ||
          group.blockedBatchEventIds.some((id, index) => id !== ids[index])))
    ) {
      await tx.done;
      throw new StaleSyncError();
    }
    await groups.put({ ...group, blockedBatchEventIds: ids });
    await tx.done;
  }

  async countOutboxEvents(groupId: string): Promise<number> {
    return this.db.count('outbox', groupSeqRange(groupId));
  }

  async getProjection(groupId: string): Promise<StoredGroupProjection | undefined> {
    return this.db.get('projections', groupId);
  }

  async putProjection(record: StoredGroupProjection): Promise<void> {
    await this.db.put('projections', record);
  }

  async putProjectionForHistory(
    groupId: string,
    generation: number,
    record: StoredGroupProjection,
  ): Promise<boolean> {
    const tx = this.db.transaction(['groups', 'projections'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const group = await groupStore.get(groupId);
    if (
      !group ||
      group.rebuildRequired ||
      (group.historyGeneration ?? 0) !== generation ||
      record.groupId !== groupId ||
      record.projectedSeq > group.lastSyncedSeq
    ) {
      await tx.done;
      return false;
    }
    const projections = tx.objectStore('projections');
    const existing = await projections.get(groupId);
    if (
      existing &&
      existing.projectedSeq <= group.lastSyncedSeq &&
      existing.projectedSeq > record.projectedSeq
    ) {
      await tx.done;
      return false;
    }
    await projections.put(record);
    await tx.done;
    return true;
  }

  async updateGroupForHistory(
    groupId: string,
    generation: number,
    patch: GroupMetadataPatch,
  ): Promise<GroupRecord | undefined> {
    const tx = this.db.transaction('groups', 'readwrite');
    const store = tx.objectStore('groups');
    const group = await store.get(groupId);
    if (!group || group.rebuildRequired || (group.historyGeneration ?? 0) !== generation) {
      await tx.done;
      return undefined;
    }
    const updated = applyMetadataPatch(group, patch);
    await store.put(updated);
    await tx.done;
    return updated;
  }

  async deleteProjection(groupId: string): Promise<void> {
    await this.db.delete('projections', groupId);
  }

  /**
   * Atomically appends one or more encrypted events to a group's local outbox.
   * Rejects writes to missing or expired groups.
   */
  async enqueueOutboxEvents(
    groupId: string,
    envelopes: readonly EncryptedEventEnvelope[],
    expectedGeneration: number,
    metadataPatch?: Pick<
      GroupMetadataPatch,
      'cachedName' | 'cachedCurrency' | 'lastOpenedAt' | 'selfParticipantId'
    >,
  ): Promise<StoredOutboxEvent[]> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const outboxStore = tx.objectStore('outbox');

    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }
    if ((group.historyGeneration ?? 0) !== expectedGeneration) {
      await tx.done;
      throw new StaleSyncError();
    }
    if (group.status === 'expired') {
      await tx.done;
      throw new StorageError('group_expired', `Group ${groupId} is expired and read-only`);
    }
    if (group.rebuildRequired) {
      await tx.done;
      throw new StorageError('group_read_only', `Group ${groupId} is rebuilding its history`);
    }
    if (group.status === 'active' && group.lastSyncedSeq === 0) {
      await tx.done;
      throw new StorageError('group_read_only', `Group ${groupId} has not been initialized`);
    }
    if (group.serverLimitReached) {
      await tx.done;
      throw new StorageError('group_read_only', `Group ${groupId} reached the event limit`);
    }

    const lastCursor = await outboxStore.openCursor(groupSeqRange(groupId), 'prev');
    let nextOrder = lastCursor ? lastCursor.value.localOrder + 1 : 1;

    const writes: Promise<unknown>[] = [];
    const stored: StoredOutboxEvent[] = [];
    for (const envelope of envelopes) {
      const item: StoredOutboxEvent = {
        groupId,
        localOrder: nextOrder,
        eventId: envelope.eventId,
        v: envelope.v,
        iv: envelope.iv,
        payload: envelope.payload,
      };
      nextOrder += 1;
      writes.push(outboxStore.put(item));
      stored.push(item);
    }

    if (metadataPatch) {
      writes.push(groupStore.put(applyMetadataPatch(group, metadataPatch)));
    }

    await Promise.all(writes);
    await tx.done;
    return stored;
  }

  /**
   * Atomically persists pulled server events, advances lastSyncedSeq, removes matching
   * entries from the local outbox, and returns the count of newly inserted confirmed events.
   */
  async applyPulledEvents(
    groupId: string,
    events: readonly StoredConfirmedEvent[],
    nextLastSyncedSeq: number,
    lastActivityAt: number,
    expectedGeneration?: number,
    serverLimitReached?: boolean,
    expectedPosition?: { readonly seq: number; readonly seqMark?: string },
  ): Promise<number> {
    const tx = this.db.transaction(['groups', 'events', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');
    const outboxStore = tx.objectStore('outbox');

    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      return 0;
    }
    if (
      group.rebuildRequired ||
      (expectedGeneration !== undefined && (group.historyGeneration ?? 0) !== expectedGeneration)
    ) {
      await tx.done;
      throw new StaleSyncError();
    }

    if (expectedPosition) {
      const currentSeq = Math.max(group.lastSyncedSeq, group.knownSeq ?? 0);
      const currentMark =
        currentSeq === 0
          ? undefined
          : currentSeq === group.knownSeq && group.knownSeqMark
            ? group.knownSeqMark
            : (await eventsStore.get([groupId, currentSeq]))?.seqMark;
      if (currentSeq !== expectedPosition.seq || currentMark !== expectedPosition.seqMark) {
        await tx.done;
        throw new StaleSyncError();
      }
    }

    const confirmedIds = new Set<string>();
    let highestEventSeq = group.lastSyncedSeq;
    let knownSeq = Math.max(group.lastSyncedSeq, group.knownSeq ?? 0);
    let knownSeqMark = group.knownSeq === knownSeq ? group.knownSeqMark : undefined;

    for (const ev of events) {
      confirmedIds.add(ev.eventId);
      if (ev.seq > highestEventSeq) {
        highestEventSeq = ev.seq;
      }
      if (ev.seq > knownSeq) {
        knownSeq = ev.seq;
        knownSeqMark = ev.seqMark;
      }
    }

    const [existingEvents, pending] = await Promise.all([
      events.length > 0
        ? Promise.all(events.map((ev) => eventsStore.get([groupId, ev.seq])))
        : Promise.resolve<Array<StoredConfirmedEvent | undefined>>([]),
      confirmedIds.size > 0
        ? outboxStore.getAll(groupSeqRange(groupId))
        : Promise.resolve<StoredOutboxEvent[]>([]),
    ]);

    if (
      events.some((event, index) => {
        const existing = existingEvents[index];
        return existing !== undefined && existing.seqMark !== event.seqMark;
      })
    ) {
      await tx.done;
      throw new StaleSyncError();
    }

    const newlySeenSeqs = new Set<number>();
    const writes: Promise<unknown>[] = [];
    let newlyStoredCount = 0;

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      if (existingEvents[i] === undefined && !newlySeenSeqs.has(ev.seq)) {
        newlySeenSeqs.add(ev.seq);
        newlyStoredCount += 1;
      }
      writes.push(eventsStore.put(ev));
    }

    for (const item of pending) {
      if (confirmedIds.has(item.eventId)) {
        writes.push(outboxStore.delete([groupId, item.localOrder]));
      }
    }

    const resolvedLastSeq = Math.max(group.lastSyncedSeq, highestEventSeq, nextLastSyncedSeq);
    const metadataPatch: GroupMetadataPatch = {
      ...(resolvedLastSeq !== group.lastSyncedSeq ? { lastSyncedSeq: resolvedLastSeq } : {}),
      lastActivityAt,
      ...(serverLimitReached !== undefined ? { serverLimitReached } : {}),
    };
    const updated = applyMetadataPatch(group, metadataPatch);
    const updatedWithKnownPosition: GroupRecord = {
      ...updated,
      knownSeq,
      ...(knownSeqMark !== undefined ? { knownSeqMark } : {}),
      ...(group.blockedBatchEventIds?.length
        ? { blockedBatchEventIds: group.blockedBatchEventIds.filter((id) => !confirmedIds.has(id)) }
        : {}),
    };
    if (
      resolvedLastSeq !== group.lastSyncedSeq ||
      lastActivityAt !== group.lastActivityAt ||
      serverLimitReached !== undefined ||
      knownSeq !== (group.knownSeq ?? 0) ||
      knownSeqMark !== group.knownSeqMark ||
      (group.blockedBatchEventIds?.some((id) => confirmedIds.has(id)) ?? false)
    ) {
      writes.push(groupStore.put(updatedWithKnownPosition));
    }

    await Promise.all(writes);
    await tx.done;
    return newlyStoredCount;
  }

  /**
   * Atomically promotes server-accepted outbox events into the confirmed events store,
   * removes them from the outbox, optionally updates status, and advances lastSyncedSeq
   * only across contiguous confirmed sequence numbers.
   */
  async commitPushedEvents(
    groupId: string,
    outboxBatch: readonly StoredOutboxEvent[],
    accepted: readonly AcceptedServerEvent[],
    lastActivityAt: number,
    nextStatus?: StoredGroupStatus,
    expectedGeneration?: number,
    serverLimitReached?: boolean,
  ): Promise<CommitPushedEventsResult> {
    const tx = this.db.transaction(['groups', 'events', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');
    const outboxStore = tx.objectStore('outbox');

    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      return { lastSyncedSeq: 0, committedCount: 0 };
    }
    if (
      group.rebuildRequired ||
      (expectedGeneration !== undefined && (group.historyGeneration ?? 0) !== expectedGeneration)
    ) {
      await tx.done;
      throw new StaleSyncError();
    }

    const batchByEventId = new Map<string, StoredOutboxEvent>();
    for (const item of outboxBatch) {
      batchByEventId.set(item.eventId, item);
    }

    const confirmedSeqs: number[] = [];
    const writes: Promise<unknown>[] = [];
    let committedCount = 0;
    const committedIds = new Set<string>();
    let knownSeq = Math.max(group.lastSyncedSeq, group.knownSeq ?? 0);
    let knownSeqMark = group.knownSeq === knownSeq ? group.knownSeqMark : undefined;

    for (const entry of accepted) {
      const outboxItem = batchByEventId.get(entry.eventId);
      if (!outboxItem) continue;
      const currentOutboxItem = await outboxStore.get([groupId, outboxItem.localOrder]);
      if (currentOutboxItem?.eventId !== entry.eventId) continue;

      const confirmed: StoredConfirmedEvent = {
        groupId,
        seq: entry.seq,
        seqMark: entry.seqMark,
        eventId: outboxItem.eventId,
        v: outboxItem.v,
        iv: outboxItem.iv,
        payload: outboxItem.payload,
      };
      writes.push(eventsStore.put(confirmed));
      writes.push(outboxStore.delete([groupId, outboxItem.localOrder]));
      confirmedSeqs.push(entry.seq);
      committedCount += 1;
      committedIds.add(entry.eventId);
      if (entry.seq > knownSeq) {
        knownSeq = entry.seq;
        knownSeqMark = entry.seqMark;
      }
    }

    const nextLastSyncedSeq = advanceContiguousSeq(group.lastSyncedSeq, confirmedSeqs);
    const patch: GroupMetadataPatch = {
      lastSyncedSeq: nextLastSyncedSeq,
      lastActivityAt,
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      ...(serverLimitReached !== undefined ? { serverLimitReached } : {}),
    };
    const updated: GroupRecord = {
      ...applyMetadataPatch(group, patch),
      knownSeq,
      ...(knownSeqMark !== undefined ? { knownSeqMark } : {}),
      ...(group.blockedBatchEventIds?.length
        ? { blockedBatchEventIds: group.blockedBatchEventIds.filter((id) => !committedIds.has(id)) }
        : {}),
    };
    writes.push(groupStore.put(updated));

    await Promise.all(writes);
    await tx.done;
    return { lastSyncedSeq: nextLastSyncedSeq, committedCount };
  }

  async getAppState(key: AppStateKey): Promise<string | undefined> {
    const record = await this.db.get('appState', key);
    return record?.value;
  }

  async setAppState(key: AppStateKey, value: string): Promise<void> {
    await this.db.put('appState', { key, value });
  }

  async deleteAppState(key: AppStateKey): Promise<void> {
    await this.db.delete('appState', key);
  }

  /**
   * Atomically transitions a group to the read-only `expired` status and clears
   * all remaining unsynced outbox events for that group so rejected or orphaned
   * offline mutations never diverge local balances from the confirmed server state.
   */
  async markGroupExpiredAndClearOutbox(
    groupId: string,
    expectedGeneration?: number,
  ): Promise<GroupRecord | undefined> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const outboxStore = tx.objectStore('outbox');

    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      return undefined;
    }
    if (expectedGeneration !== undefined && (group.historyGeneration ?? 0) !== expectedGeneration) {
      await tx.done;
      throw new StaleSyncError();
    }

    const updated: GroupRecord = {
      ...applyMetadataPatch(group, { status: 'expired', serverLimitReached: false }),
      historyGeneration: (group.historyGeneration ?? 0) + 1,
      rebuildRequired: false,
      rebuildPreviousLastSyncedSeq: undefined,
      blockedBatchEventIds: [],
    };
    await Promise.all([groupStore.put(updated), outboxStore.delete(groupSeqRange(groupId))]);
    await tx.done;
    return updated;
  }

  async beginHistoryRebuild(
    groupId: string,
    expectedGeneration: number,
  ): Promise<HistoryRebuildState | undefined> {
    const tx = this.db.transaction(['groups', 'events', 'outbox', 'projections'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      return undefined;
    }
    if ((group.historyGeneration ?? 0) !== expectedGeneration) {
      await tx.done;
      throw new StaleSyncError();
    }
    if (group.status === 'expired') {
      await tx.done;
      return undefined;
    }
    if (group.rebuildRequired) {
      const state = {
        generation: group.historyGeneration ?? 0,
        discardedOutboxCount: group.historyResetDiscardedCount ?? 0,
      };
      await tx.done;
      return state;
    }

    const outboxStore = tx.objectStore('outbox');
    const discardedOutboxCount = await outboxStore.count(groupSeqRange(groupId));
    const generation = (group.historyGeneration ?? 0) + 1;
    const updated: GroupRecord = {
      ...group,
      lastSyncedSeq: 0,
      knownSeq: 0,
      knownSeqMark: undefined,
      lastActivityAt: null,
      historyGeneration: generation,
      rebuildRequired: true,
      rebuildPreviousLastSyncedSeq: group.lastSyncedSeq,
      serverLimitReached: false,
      historyResetDiscardedCount: discardedOutboxCount,
      blockedBatchEventIds: [],
    };
    await Promise.all([
      groupStore.put(updated),
      tx.objectStore('events').delete(groupSeqRange(groupId)),
      outboxStore.delete(groupSeqRange(groupId)),
      tx.objectStore('projections').delete(groupId),
    ]);
    await tx.done;
    return { generation, discardedOutboxCount };
  }

  async completeHistoryRebuild(
    groupId: string,
    generation: number,
    input: HistoryRebuildInput,
  ): Promise<GroupRecord | undefined> {
    const tx = this.db.transaction(
      ['groups', 'events', 'projections', 'stagedEvents'],
      'readwrite',
    );
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');
    const projectionsStore = tx.objectStore('projections');
    const stagedEventsStore = tx.objectStore('stagedEvents');
    await assertStageActive(stagedEventsStore, input.stageId, groupId);
    const group = await groupStore.get(groupId);
    if (
      !group ||
      group.status === 'expired' ||
      !group.rebuildRequired ||
      (group.historyGeneration ?? 0) !== generation
    ) {
      await tx.done;
      return undefined;
    }

    if (input.lastSyncedSeq > 0) {
      const finalStagedEvent = await stagedEventsStore.get([input.stageId, input.lastSyncedSeq]);
      if (
        !finalStagedEvent ||
        isStageMarker(finalStagedEvent) ||
        finalStagedEvent.groupId !== groupId ||
        finalStagedEvent.seqMark !== input.lastSeqMark
      ) {
        await tx.done;
        throw new Error('Cannot complete history rebuild without its final staged event.');
      }
    }

    const updated: GroupRecord = {
      ...group,
      status: 'active',
      lastSyncedSeq: input.lastSyncedSeq,
      knownSeq: input.lastSyncedSeq,
      ...(input.lastSeqMark !== undefined ? { knownSeqMark: input.lastSeqMark } : {}),
      lastActivityAt: input.lastActivityAt,
      cachedName: input.cachedName,
      cachedCurrency: input.cachedCurrency,
      serverLimitReached: input.serverLimitReached,
      rebuildRequired: false,
      rebuildPreviousLastSyncedSeq: undefined,
      historyGeneration: generation,
      selfParticipantId: input.selfParticipantId ?? undefined,
    };

    await Promise.all([groupStore.put(updated), projectionsStore.put(input.projection)]);
    await transferStagedEvents(stagedEventsStore, eventsStore, input.stageId, groupId);
    await tx.done;
    return updated;
  }

  async clearHistoryResetNotice(groupId: string): Promise<void> {
    const tx = this.db.transaction('groups', 'readwrite');
    const store = tx.objectStore('groups');
    const group = await store.get(groupId);
    if (group) {
      await store.put({ ...group, historyResetDiscardedCount: undefined });
    }
    await tx.done;
  }
}

/**
 * Opens (or initializes) the fsplit_db IndexedDB database.
 */
export async function openFsplitStorage(dbName: string = DB_NAME): Promise<FsplitStorage> {
  const db = await openDB<FsplitDBSchema>(dbName, DB_VERSION, {
    upgrade(database) {
      if (!database.objectStoreNames.contains('groups')) {
        database.createObjectStore('groups', { keyPath: 'groupId' });
      }
      if (!database.objectStoreNames.contains('events')) {
        database.createObjectStore('events', { keyPath: ['groupId', 'seq'] });
      }
      if (!database.objectStoreNames.contains('stagedEvents')) {
        database.createObjectStore('stagedEvents', { keyPath: ['stageId', 'seq'] });
      }
      if (!database.objectStoreNames.contains('outbox')) {
        database.createObjectStore('outbox', { keyPath: ['groupId', 'localOrder'] });
      }
      if (!database.objectStoreNames.contains('projections')) {
        database.createObjectStore('projections', { keyPath: 'groupId' });
      }
      if (!database.objectStoreNames.contains('appState')) {
        database.createObjectStore('appState', { keyPath: 'key' });
      }
    },
  });

  const storage = new FsplitStorage(db);
  if (getWebLocks()) {
    try {
      await storage.discardAbandonedStages();
    } catch (error) {
      storage.close();
      throw error;
    }
  } else {
    console.warn('Web Locks are unavailable; temporary history data cannot be safely cleaned up.');
  }
  return storage;
}
