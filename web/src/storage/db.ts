import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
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

/**
 * IndexedDB persistence repository for fsplit groups, confirmed event logs,
 * unsynced offline outbox events, incremental confirmed projection snapshots,
 * and local app state.
 */
export class FsplitStorage {
  private readonly db: IDBPDatabase<FsplitDBSchema>;

  constructor(db: IDBPDatabase<FsplitDBSchema>) {
    this.db = db;
  }

  close(): void {
    this.db.close();
  }

  async getGroup(groupId: string): Promise<GroupRecord | undefined> {
    return this.db.get('groups', groupId);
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
   * Persists a newly opened remote group together with its confirmed events and optional
   * initial confirmed projection snapshot. Uses a transactional read-modify-write so local
   * metadata (such as `selfParticipantId` written concurrently by another tab) is preserved.
   */
  async saveOpenedRemoteGroup(
    group: GroupRecord,
    confirmedEvents: readonly StoredConfirmedEvent[],
    initialProjection?: StoredGroupProjection,
  ): Promise<GroupRecord> {
    const tx = this.db.transaction(['groups', 'events', 'projections'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');
    const projectionsStore = tx.objectStore('projections');

    const [existing, existingProjection] = await Promise.all([
      groupStore.get(group.groupId),
      initialProjection ? projectionsStore.get(group.groupId) : Promise.resolve(undefined),
    ]);

    const merged: GroupRecord = existing
      ? {
          ...group,
          lastSyncedSeq: Math.max(existing.lastSyncedSeq, group.lastSyncedSeq),
          lastOpenedAt: Math.max(existing.lastOpenedAt, group.lastOpenedAt),
          lastActivityAt: latestActivity(existing.lastActivityAt, group.lastActivityAt),
          ...(group.selfParticipantId !== undefined
            ? { selfParticipantId: group.selfParticipantId }
            : existing.selfParticipantId !== undefined
              ? { selfParticipantId: existing.selfParticipantId }
              : {}),
        }
      : group;

    const writes: Promise<unknown>[] = [groupStore.put(merged)];
    for (const ev of confirmedEvents) {
      writes.push(eventsStore.put(ev));
    }

    const shouldPutProjection =
      initialProjection !== undefined &&
      initialProjection.groupId === group.groupId &&
      initialProjection.projectedSeq <= merged.lastSyncedSeq &&
      (existingProjection === undefined ||
        existingProjection.projectionVersion !== initialProjection.projectionVersion ||
        existingProjection.projectedSeq < initialProjection.projectedSeq);

    if (shouldPutProjection && initialProjection) {
      writes.push(projectionsStore.put(initialProjection));
    }

    await Promise.all(writes);
    await tx.done;

    return merged;
  }

  /**
   * Atomically removes a group, its confirmed and outbox events, and its cached
   * projection snapshot from local storage.
   */
  async deleteGroup(groupId: string): Promise<void> {
    const tx = this.db.transaction(['groups', 'events', 'outbox', 'projections'], 'readwrite');
    const range = groupSeqRange(groupId);
    await Promise.all([
      tx.objectStore('groups').delete(groupId),
      tx.objectStore('events').delete(range),
      tx.objectStore('outbox').delete(range),
      tx.objectStore('projections').delete(groupId),
    ]);
    await tx.done;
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

  async countOutboxEvents(groupId: string): Promise<number> {
    return this.db.count('outbox', groupSeqRange(groupId));
  }

  async getProjection(groupId: string): Promise<StoredGroupProjection | undefined> {
    return this.db.get('projections', groupId);
  }

  async putProjection(record: StoredGroupProjection): Promise<void> {
    await this.db.put('projections', record);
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
    if (group.status === 'expired') {
      await tx.done;
      throw new StorageError('group_expired', `Group ${groupId} is expired and read-only`);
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

    const confirmedIds = new Set<string>();
    let highestEventSeq = group.lastSyncedSeq;

    for (const ev of events) {
      confirmedIds.add(ev.eventId);
      if (ev.seq > highestEventSeq) {
        highestEventSeq = ev.seq;
      }
    }

    const [existingKeys, pending] = await Promise.all([
      events.length > 0
        ? Promise.all(events.map((ev) => eventsStore.getKey([groupId, ev.seq])))
        : Promise.resolve<Array<[string, number] | undefined>>([]),
      confirmedIds.size > 0
        ? outboxStore.getAll(groupSeqRange(groupId))
        : Promise.resolve<StoredOutboxEvent[]>([]),
    ]);

    const newlySeenSeqs = new Set<number>();
    const writes: Promise<unknown>[] = [];
    let newlyStoredCount = 0;

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      if (existingKeys[i] === undefined && !newlySeenSeqs.has(ev.seq)) {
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
    if (resolvedLastSeq !== group.lastSyncedSeq || lastActivityAt !== group.lastActivityAt) {
      writes.push(
        groupStore.put(
          applyMetadataPatch(group, { lastSyncedSeq: resolvedLastSeq, lastActivityAt }),
        ),
      );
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

    const batchByEventId = new Map<string, StoredOutboxEvent>();
    for (const item of outboxBatch) {
      batchByEventId.set(item.eventId, item);
    }

    const confirmedSeqs: number[] = [];
    const writes: Promise<unknown>[] = [];
    let committedCount = 0;

    for (const entry of accepted) {
      const outboxItem = batchByEventId.get(entry.eventId);
      if (!outboxItem) continue;

      const confirmed: StoredConfirmedEvent = {
        groupId,
        seq: entry.seq,
        eventId: outboxItem.eventId,
        v: outboxItem.v,
        iv: outboxItem.iv,
        payload: outboxItem.payload,
      };
      writes.push(eventsStore.put(confirmed));
      writes.push(outboxStore.delete([groupId, outboxItem.localOrder]));
      confirmedSeqs.push(entry.seq);
      committedCount += 1;
    }

    const nextLastSyncedSeq = advanceContiguousSeq(group.lastSyncedSeq, confirmedSeqs);
    const patch: GroupMetadataPatch = {
      lastSyncedSeq: nextLastSyncedSeq,
      lastActivityAt,
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
    };
    writes.push(groupStore.put(applyMetadataPatch(group, patch)));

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
  async markGroupExpiredAndClearOutbox(groupId: string): Promise<GroupRecord | undefined> {
    const tx = this.db.transaction(['groups', 'outbox'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const outboxStore = tx.objectStore('outbox');

    const group = await groupStore.get(groupId);
    if (!group) {
      await tx.done;
      return undefined;
    }

    const updated = applyMetadataPatch(group, { status: 'expired' });
    await Promise.all([groupStore.put(updated), outboxStore.delete(groupSeqRange(groupId))]);
    await tx.done;
    return updated;
  }
}

/**
 * Opens (or initializes) the fsplit_db IndexedDB database (version 1).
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

  return new FsplitStorage(db);
}
