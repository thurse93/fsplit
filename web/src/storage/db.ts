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
  appState: {
    key: AppStateKey;
    value: AppStateRecord;
  };
}

function groupSeqRange(groupId: string): IDBKeyRange {
  return IDBKeyRange.bound([groupId, 0], [groupId, Number.MAX_SAFE_INTEGER]);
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

function applyMetadataPatch(existing: GroupRecord, patch: GroupMetadataPatch): GroupRecord {
  const next: {
    groupId: string;
    secret: string;
    status: StoredGroupStatus;
    lastSyncedSeq: number;
    cachedName: string;
    cachedCurrency: string;
    lastOpenedAt: number;
    selfParticipantId?: string;
  } = {
    groupId: existing.groupId,
    secret: existing.secret,
    status: patch.status ?? existing.status,
    lastSyncedSeq: patch.lastSyncedSeq ?? existing.lastSyncedSeq,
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
 * unsynced offline outbox events, and local app state.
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

    await groupStore.put(record);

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
      await outboxStore.put(item);
      stored.push(item);
    }

    await tx.done;
    return stored;
  }

  /**
   * Persists a newly opened remote group together with its confirmed events.
   * Uses a transactional read-modify-write so local metadata (such as
   * `selfParticipantId` written concurrently by another tab) is preserved.
   */
  async saveOpenedRemoteGroup(
    group: GroupRecord,
    confirmedEvents: readonly StoredConfirmedEvent[],
  ): Promise<GroupRecord> {
    const tx = this.db.transaction(['groups', 'events'], 'readwrite');
    const groupStore = tx.objectStore('groups');
    const eventsStore = tx.objectStore('events');

    const existing = await groupStore.get(group.groupId);
    const merged: GroupRecord = existing
      ? {
          ...group,
          lastSyncedSeq: Math.max(existing.lastSyncedSeq, group.lastSyncedSeq),
          lastOpenedAt: Math.max(existing.lastOpenedAt, group.lastOpenedAt),
          ...(group.selfParticipantId !== undefined
            ? { selfParticipantId: group.selfParticipantId }
            : existing.selfParticipantId !== undefined
              ? { selfParticipantId: existing.selfParticipantId }
              : {}),
        }
      : group;

    await groupStore.put(merged);
    for (const ev of confirmedEvents) {
      await eventsStore.put(ev);
    }
    await tx.done;

    return merged;
  }

  /**
   * Atomically removes a group and all its confirmed and outbox events from local storage.
   */
  async deleteGroup(groupId: string): Promise<void> {
    const tx = this.db.transaction(['groups', 'events', 'outbox'], 'readwrite');
    const range = groupSeqRange(groupId);
    await tx.objectStore('groups').delete(groupId);
    await tx.objectStore('events').delete(range);
    await tx.objectStore('outbox').delete(range);
    await tx.done;
  }

  async listConfirmedEvents(groupId: string): Promise<StoredConfirmedEvent[]> {
    return this.db.getAll('events', groupSeqRange(groupId));
  }

  async listOutboxEvents(groupId: string): Promise<StoredOutboxEvent[]> {
    return this.db.getAll('outbox', groupSeqRange(groupId));
  }

  async countOutboxEvents(groupId: string): Promise<number> {
    return this.db.count('outbox', groupSeqRange(groupId));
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
      await outboxStore.put(item);
      stored.push(item);
    }

    if (metadataPatch) {
      await groupStore.put(applyMetadataPatch(group, metadataPatch));
    }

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
    let newlyStoredCount = 0;

    for (const ev of events) {
      const existing = await eventsStore.get([groupId, ev.seq]);
      if (!existing) {
        newlyStoredCount += 1;
      }
      await eventsStore.put(ev);
      confirmedIds.add(ev.eventId);
      if (ev.seq > highestEventSeq) {
        highestEventSeq = ev.seq;
      }
    }

    if (confirmedIds.size > 0) {
      const pending = await outboxStore.getAll(groupSeqRange(groupId));
      for (const item of pending) {
        if (confirmedIds.has(item.eventId)) {
          await outboxStore.delete([groupId, item.localOrder]);
        }
      }
    }

    const resolvedLastSeq = Math.max(group.lastSyncedSeq, highestEventSeq, nextLastSyncedSeq);
    if (resolvedLastSeq !== group.lastSyncedSeq) {
      await groupStore.put(applyMetadataPatch(group, { lastSyncedSeq: resolvedLastSeq }));
    }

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
      await eventsStore.put(confirmed);
      await outboxStore.delete([groupId, outboxItem.localOrder]);
      confirmedSeqs.push(entry.seq);
      committedCount += 1;
    }

    const nextLastSyncedSeq = advanceContiguousSeq(group.lastSyncedSeq, confirmedSeqs);
    const patch: GroupMetadataPatch = {
      lastSyncedSeq: nextLastSyncedSeq,
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
    };
    await groupStore.put(applyMetadataPatch(group, patch));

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
      if (!database.objectStoreNames.contains('appState')) {
        database.createObjectStore('appState', { keyPath: 'key' });
      }
    },
  });

  return new FsplitStorage(db);
}
