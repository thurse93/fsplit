import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptEvent, generateGroupSecret } from '../crypto';
import { DomainEventPayload } from '../domain';
import {
  FsplitStorage,
  importLinksIntoStorage,
  LINKS_EXPORT_FORMAT,
  LINKS_EXPORT_VERSION,
  openFsplitStorage,
  StaleSyncError,
} from '../storage';
import {
  ApiError,
  FetchApiClient,
  MAX_PUSH_BODY_BYTES,
  measurePushBodyBytes,
  SyncEngine,
  type FsplitApiClient,
} from './index';
import { MockServer, mockSeqMark, nextDbName, SERVER_MAX_BODY_BYTES } from './syncTestFixtures';
describe('SyncEngine lifecycle & synchronization', () => {
  let server: MockServer;
  let storageNameA: string;
  let storageA: FsplitStorage;
  let storageB: FsplitStorage;
  let engineA: SyncEngine;
  let engineB: SyncEngine;

  beforeEach(async () => {
    server = new MockServer();
    storageNameA = nextDbName();
    storageA = await openFsplitStorage(storageNameA);
    storageB = await openFsplitStorage(nextDbName());

    const apiA = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
    const apiB = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });

    engineA = new SyncEngine({ storage: storageA, api: apiA });
    engineB = new SyncEngine({ storage: storageB, api: apiB });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storageA.close();
    storageB.close();
  });

  it('handles offline creation (local_pending), preserves outbox on network failure, then syncs to active', async () => {
    server.offline = true;

    const created = await engineA.createLocalGroup({
      name: 'Italy 2026',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    expect(created.group.status).toBe('local_pending');
    expect(created.group.selfParticipantId).toBe(
      created.state.activeParticipants[0]?.participantId,
    );
    expect(created.pendingCount).toBe(3);

    const offlineSync = await engineA.syncGroup(created.group.groupId);
    expect(offlineSync.status).toBe('offline_or_error');
    if (offlineSync.status === 'offline_or_error') {
      expect(offlineSync.groupStatus).toBe('local_pending');
      expect(offlineSync.pendingCount).toBe(3);
    }

    // Go online and sync -> transitions to active.
    server.offline = false;
    const onlineSync = await engineA.syncGroup(created.group.groupId);
    expect(onlineSync).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 3,
      lastSyncedSeq: 3,
    });

    const stored = await storageA.getGroup(created.group.groupId);
    expect(stored?.status).toBe('active');
    expect(stored?.lastSyncedSeq).toBe(3);
    expect(stored?.selfParticipantId).toBe(created.group.selfParticipantId);
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
  });

  it('rechecks local group creation after another tab completes it', async () => {
    const sharedStorage = await openFsplitStorage(storageNameA);
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    let signalSecond!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondWaiting = new Promise<void>((resolve) => {
      signalSecond = resolve;
    });
    const base = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
    let createCalls = 0;
    const api: FsplitApiClient = {
      async createGroup(groupId, token, events) {
        createCalls += 1;
        signalFirst();
        await gate;
        return base.createGroup(groupId, token, events);
      },
      listEvents: (groupId, token, after, limit, known) =>
        base.listEvents(groupId, token, after, limit, known),
      appendEvents: (groupId, token, events, known) =>
        base.appendEvents(groupId, token, events, known),
      fetchMeta: () => base.fetchMeta(),
    };
    const firstEngine = new SyncEngine({ storage: storageA, api });
    const secondEngine = new SyncEngine({ storage: sharedStorage, api, pushBatchSize: 1 });
    try {
      const created = await firstEngine.createLocalGroup({
        name: 'Concurrent create',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      const requestLock = sharedStorage.withGroupPushLock.bind(sharedStorage);
      vi.spyOn(sharedStorage, 'withGroupPushLock').mockImplementation((groupId, operation) => {
        signalSecond();
        return requestLock(groupId, operation);
      });
      const firstSync = firstEngine.syncGroup(created.group.groupId);
      let secondSync: ReturnType<typeof secondEngine.syncGroup> | undefined;
      try {
        await firstStarted;
        secondSync = secondEngine.syncGroup(created.group.groupId);
        await secondWaiting;
        expect(createCalls).toBe(1);
        releaseFirst();
        expect((await firstSync).status).toBe('synced');
        expect((await secondSync).status).toBe('synced');
        expect(createCalls).toBe(1);
        expect(server.groups.get(created.group.groupId)?.events).toHaveLength(3);
        expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
      } finally {
        releaseFirst();
        await firstSync;
        await secondSync;
      }
    } finally {
      releaseFirst();
      sharedStorage.close();
    }
  });

  it('enforces a valid selfParticipantIndex on createLocalGroup', async () => {
    await expect(
      engineA.createLocalGroup({
        name: 'Bad Index Negative',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: -1,
      }),
    ).rejects.toThrow(/selfParticipantIndex/);

    await expect(
      engineA.createLocalGroup({
        name: 'Bad Index Out Of Bounds',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 2,
      }),
    ).rejects.toThrow(/selfParticipantIndex/);

    await expect(
      engineA.createLocalGroup({
        name: 'Bad Index Float',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0.5,
      }),
    ).rejects.toThrow(/selfParticipantIndex/);

    const created = await engineA.createLocalGroup({
      name: 'Second Self',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 1,
    });
    expect(created.group.selfParticipantId).toBe(
      created.state.activeParticipants[1]?.participantId,
    );
  });

  it('opens a shared link on device B, handles not_found without persisting, and syncs concurrent edits with post-pull', async () => {
    // Unknown link returns not_found and is not persisted in IndexedDB.
    const unknownSecret = generateGroupSecret();
    const notFound = await engineB.openGroupFromSecret(unknownSecret);
    expect(notFound.status).toBe('not_found');
    expect(await storageB.listGroups()).toHaveLength(0);

    // Device A creates and syncs a group.
    const created = await engineA.createLocalGroup({
      name: 'Alps Trip',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    // Device B opens the link (selfParticipantId remains unset until chosen in the UI gate).
    const openedB = await engineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    if (openedB.status !== 'opened') return;
    expect(openedB.state.name).toBe('Alps Trip');
    expect(openedB.state.activeParticipants).toHaveLength(2);
    expect(openedB.group.selfParticipantId).toBeUndefined();

    const alexId = openedB.state.activeParticipants[0]?.participantId ?? '';
    const samId = openedB.state.activeParticipants[1]?.participantId ?? '';

    // Device A renames the group and syncs while Device B is about to push an expense concurrently.
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Dolomites 2026' },
      },
      0,
    );
    await engineA.syncGroup(created.group.groupId);

    // Device B adds an expense offline and syncs: Pull gets seq 4, Push sends seq 5.
    const expensePayload: DomainEventPayload = {
      type: 'entry.upsert',
      data: {
        entryId: crypto.randomUUID(),
        kind: 'expense',
        description: 'Lift Tickets',
        date: '2026-08-03',
        amount: 6000,
        payers: [{ participantId: alexId, amount: 6000 }],
        split: {
          mode: 'equal',
          participants: [{ participantId: alexId }, { participantId: samId }],
        },
        updatedAt: '2026-08-03T10:00:00Z',
      },
    };
    await engineB.enqueueGroupEvent(created.group.groupId, expensePayload, 0);

    const syncB = await engineB.syncGroup(created.group.groupId);
    expect(syncB).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 1,
      pushedCount: 1,
      lastSyncedSeq: 5,
    });

    const loadedB = await engineB.loadGroupState(created.group.groupId);
    expect(loadedB?.state.name).toBe('Dolomites 2026');
    expect(loadedB?.group.cachedName).toBe('Dolomites 2026');
    expect(loadedB?.state.totalExpenses).toBe(6000);
  });

  it('rebuilds the current server history after a restore rolls 100 events back to 80', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Restore rollback',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    await engineA.enqueueGroupEvents(
      created.group.groupId,
      Array.from({ length: 97 }, (_, index) => ({
        type: 'group.meta.update' as const,
        data: { name: `Remote version ${index + 1}` },
      })),
      0,
    );
    await engineA.syncGroup(created.group.groupId);
    expect((await storageA.getGroup(created.group.groupId))?.lastSyncedSeq).toBe(100);

    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Unsynced local edit' },
      },
      0,
    );
    const serverGroup = server.groups.get(created.group.groupId);
    expect(serverGroup?.events).toHaveLength(100);
    if (!serverGroup) throw new Error('Expected the server group to exist.');
    serverGroup.events.splice(80);
    server.lastActivityAt = 1_700_000_000;

    const outcome = await engineA.syncGroup(created.group.groupId);
    expect(outcome).toMatchObject({
      status: 'synced',
      historyRebuilt: true,
      discardedOutboxCount: 1,
      lastSyncedSeq: 80,
    });

    const loaded = await engineA.loadGroupState(created.group.groupId);
    expect(loaded?.group.lastActivityAt).toBe(1_700_000_000);
    expect(loaded?.group.cachedName).toBe('Remote version 77');
    expect(loaded?.group.historyResetDiscardedCount).toBe(1);
    expect(loaded?.state.name).toBe('Remote version 77');
    expect(loaded?.pendingCount).toBe(0);
    expect(await storageA.listConfirmedEvents(created.group.groupId)).toHaveLength(80);
    expect(serverGroup.events).toHaveLength(80);
  });

  it('checks the highest marked event above lastSyncedSeq and detects a reissued position', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Reissued marker',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Server event above cursor' },
      },
      0,
    );
    await engineA.syncGroup(created.group.groupId);

    const priorPosition = await storageA.getKnownPosition(created.group.groupId);
    expect(priorPosition?.seq).toBe(4);
    const groupRecord = await storageA.getGroup(created.group.groupId);
    expect(groupRecord).toBeDefined();
    if (!groupRecord) throw new Error('Expected the local group to exist.');
    await storageA.updateGroup(created.group.groupId, { lastSyncedSeq: 3 });
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Discarded local edit' },
      },
      0,
    );

    const serverGroup = server.groups.get(created.group.groupId);
    const reissued = serverGroup?.events[3];
    expect(reissued).toBeDefined();
    if (!serverGroup || !reissued) throw new Error('Expected sequence 4 to exist on the server.');
    const reissuedSeqMark = mockSeqMark(4, 999);
    serverGroup.events[3] = { ...reissued, seqMark: reissuedSeqMark };

    const outcome = await engineA.syncGroup(created.group.groupId);
    expect(outcome).toMatchObject({
      status: 'synced',
      historyRebuilt: true,
      discardedOutboxCount: 1,
      lastSyncedSeq: 4,
    });
    expect((await storageA.getKnownPosition(created.group.groupId))?.seqMark).toBe(reissuedSeqMark);
    expect((await engineA.loadGroupState(created.group.groupId))?.state.name).toBe(
      'Server event above cursor',
    );
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
  });

  it('detects a restore between pull and push and rebuilds instead of sending stale outbox data', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Restore during sync',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Must not be pushed' },
      },
      0,
    );

    const serverGroup = server.groups.get(created.group.groupId);
    const priorEvent = serverGroup?.events[2];
    expect(priorEvent).toBeDefined();
    if (!serverGroup || !priorEvent) throw new Error('Expected server history to exist.');
    let reissuedSeqMark = '';
    const baseApi = new FetchApiClient({
      fetchFn: server.fetchFn,
      baseUrl: 'https://fsplit.test',
    });
    let restored = false;
    const racingApi: FsplitApiClient = {
      createGroup: (groupId, token, events) => baseApi.createGroup(groupId, token, events),
      async listEvents(groupId, token, afterSeq, limit, knownPosition) {
        const response = await baseApi.listEvents(groupId, token, afterSeq, limit, knownPosition);
        if (!restored) {
          restored = true;
          reissuedSeqMark = mockSeqMark(priorEvent.seq, 1_001);
          serverGroup.events[2] = { ...priorEvent, seqMark: reissuedSeqMark };
        }
        return response;
      },
      appendEvents: (groupId, token, events, knownPosition) =>
        baseApi.appendEvents(groupId, token, events, knownPosition),
      fetchMeta: () => baseApi.fetchMeta(),
    };
    const racingEngine = new SyncEngine({ storage: storageA, api: racingApi });

    const outcome = await racingEngine.syncGroup(created.group.groupId);
    expect(outcome).toMatchObject({
      status: 'synced',
      historyRebuilt: true,
      discardedOutboxCount: 1,
      lastSyncedSeq: 3,
    });
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
    expect((await storageA.getKnownPosition(created.group.groupId))?.seqMark).toBe(reissuedSeqMark);
    expect((await racingEngine.loadGroupState(created.group.groupId))?.state.name).toBe(
      'Restore during sync',
    );
  });

  it('keeps a failed rebuild durable and completes it on a later sync attempt', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Retry rebuild',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Unsynced before retry' },
      },
      0,
    );

    const baseApi = new FetchApiClient({
      fetchFn: server.fetchFn,
      baseUrl: 'https://fsplit.test',
    });
    let listCalls = 0;
    const interruptedApi: FsplitApiClient = {
      createGroup: (groupId, token, events) => baseApi.createGroup(groupId, token, events),
      async listEvents() {
        listCalls += 1;
        if (listCalls === 1) {
          throw new ApiError('http', 409, 'history_conflict', 'History changed.');
        }
        throw new ApiError('network', null, 'network_error', 'Network unavailable.');
      },
      appendEvents: (groupId, token, events, knownPosition) =>
        baseApi.appendEvents(groupId, token, events, knownPosition),
      fetchMeta: () => baseApi.fetchMeta(),
    };
    const interruptedEngine = new SyncEngine({ storage: storageA, api: interruptedApi });

    const interrupted = await interruptedEngine.syncGroup(created.group.groupId);
    expect(interrupted.status).toBe('offline_or_error');
    expect((await storageA.getGroup(created.group.groupId))?.rebuildRequired).toBe(true);
    expect(await storageA.listConfirmedEvents(created.group.groupId)).toEqual([]);
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);

    const retried = await engineA.syncGroup(created.group.groupId);
    expect(retried).toMatchObject({
      status: 'synced',
      historyRebuilt: true,
      discardedOutboxCount: 1,
      lastSyncedSeq: 3,
    });
    expect((await storageA.getGroup(created.group.groupId))?.rebuildRequired).toBe(false);
    expect((await engineA.loadGroupState(created.group.groupId))?.state.name).toBe('Retry rebuild');
  });

  it('ignores a delayed pull from another tab after a rebuild generation changes', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Cross-tab history',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    const openedB = await engineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    await engineB.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Remote tab edit' },
      },
      0,
    );
    await engineB.syncGroup(created.group.groupId);

    const sharedTabStorage = await openFsplitStorage(storageNameA);
    try {
      const baseApi = new FetchApiClient({
        fetchFn: server.fetchFn,
        baseUrl: 'https://fsplit.test',
      });
      let releasePage: (() => void) | undefined;
      let signalPageFetched: (() => void) | undefined;
      const pageFetched = new Promise<void>((resolve) => {
        signalPageFetched = resolve;
      });
      const pageGate = new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      let delayed = false;
      const delayedApi: FsplitApiClient = {
        createGroup: (groupId, token, events) => baseApi.createGroup(groupId, token, events),
        async listEvents(groupId, token, afterSeq, limit, knownPosition) {
          const page = await baseApi.listEvents(groupId, token, afterSeq, limit, knownPosition);
          if (!delayed) {
            delayed = true;
            signalPageFetched?.();
            await pageGate;
          }
          return page;
        },
        appendEvents: (groupId, token, events, knownPosition) =>
          baseApi.appendEvents(groupId, token, events, knownPosition),
        fetchMeta: () => baseApi.fetchMeta(),
      };
      const delayedEngine = new SyncEngine({ storage: storageA, api: delayedApi });
      const rebuildingEngine = new SyncEngine({ storage: sharedTabStorage, api: baseApi });

      const delayedSync = delayedEngine.syncGroup(created.group.groupId);
      await pageFetched;

      const serverGroup = server.groups.get(created.group.groupId);
      const lastEvent = serverGroup?.events[3];
      expect(lastEvent).toBeDefined();
      if (!serverGroup || !lastEvent) throw new Error('Expected the remote edit on the server.');
      const restoredSeqMark = mockSeqMark(lastEvent.seq, 2_001);
      serverGroup.events[3] = { ...lastEvent, seqMark: restoredSeqMark };

      const rebuildState = await sharedTabStorage.beginHistoryRebuild(created.group.groupId, 0);
      expect(rebuildState).toBeDefined();
      const rebuildOutcome = await rebuildingEngine.syncGroup(created.group.groupId);
      expect(rebuildOutcome).toMatchObject({ status: 'synced', historyRebuilt: true });

      releasePage?.();
      await delayedSync;

      expect((await storageA.getKnownPosition(created.group.groupId))?.seqMark).toBe(
        restoredSeqMark,
      );
      expect((await delayedEngine.loadGroupState(created.group.groupId))?.state.name).toBe(
        'Remote tab edit',
      );
    } finally {
      sharedTabStorage.close();
    }
  });

  it('does not discard a new edit when a stale rebuild starts after another tab completed one', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Delayed rebuild',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Old pending edit' },
      },
      0,
    );
    const serverGroup = server.groups.get(created.group.groupId);
    const lastEvent = serverGroup?.events[2];
    if (!serverGroup || !lastEvent) throw new Error('Expected the server history.');
    serverGroup.events[2] = { ...lastEvent, seqMark: mockSeqMark(3, 4_000) };

    const sharedTabStorage = await openFsplitStorage(storageNameA);
    try {
      const baseApi = new FetchApiClient({
        fetchFn: server.fetchFn,
        baseUrl: 'https://fsplit.test',
      });
      const otherTab = new SyncEngine({ storage: sharedTabStorage, api: baseApi });
      let releaseStart: (() => void) | undefined;
      let signalStart: (() => void) | undefined;
      const waiting = new Promise<void>((resolve) => {
        signalStart = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      const begin = storageA.beginHistoryRebuild.bind(storageA);
      vi.spyOn(storageA, 'beginHistoryRebuild').mockImplementation(async (...args) => {
        signalStart?.();
        await gate;
        return begin(...args);
      });

      const delayedSync = engineA.syncGroup(created.group.groupId);
      await waiting;
      expect(await otherTab.syncGroup(created.group.groupId)).toMatchObject({
        status: 'synced',
        historyRebuilt: true,
        discardedOutboxCount: 1,
      });
      await otherTab.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'New pending edit' },
        },
        1,
      );
      const pending = await sharedTabStorage.listOutboxEvents(created.group.groupId);
      server.offline = true;
      releaseStart?.();
      expect((await delayedSync).status).toBe('offline_or_error');
      expect(await storageA.listOutboxEvents(created.group.groupId)).toEqual(pending);
      expect((await storageA.getGroup(created.group.groupId))?.historyGeneration).toBe(1);

      server.offline = false;
      expect((await engineA.syncGroup(created.group.groupId)).status).toBe('synced');
      expect((await engineA.loadGroupState(created.group.groupId))?.state.name).toBe(
        'New pending edit',
      );
    } finally {
      sharedTabStorage.close();
    }
  });

  it('rejects edits tied to the previous generation before and during enqueue', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Edit generation',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    const sharedTabStorage = await openFsplitStorage(storageNameA);
    try {
      const baseApi = new FetchApiClient({
        fetchFn: server.fetchFn,
        baseUrl: 'https://fsplit.test',
      });
      const otherTab = new SyncEngine({ storage: sharedTabStorage, api: baseApi });
      let releaseWrite: (() => void) | undefined;
      let signalWrite: (() => void) | undefined;
      const waiting = new Promise<void>((resolve) => {
        signalWrite = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      const enqueue = storageA.enqueueOutboxEvents.bind(storageA);
      const spy = vi.spyOn(storageA, 'enqueueOutboxEvents').mockImplementation(async (...args) => {
        signalWrite?.();
        await gate;
        return enqueue(...args);
      });

      const oldEdit = engineA.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Old in-flight edit' },
        },
        0,
      );
      await waiting;
      await sharedTabStorage.beginHistoryRebuild(created.group.groupId, 0);
      expect((await otherTab.syncGroup(created.group.groupId)).status).toBe('synced');
      releaseWrite?.();
      await expect(oldEdit).rejects.toBeInstanceOf(StaleSyncError);
      spy.mockRestore();

      await expect(
        engineA.enqueueGroupEvent(
          created.group.groupId,
          {
            type: 'group.meta.update',
            data: { name: 'Old UI edit' },
          },
          0,
        ),
      ).rejects.toBeInstanceOf(StaleSyncError);
      expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
      expect(server.groups.get(created.group.groupId)?.events).toHaveLength(3);

      await engineA.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Fresh edit' },
        },
        1,
      );
      expect((await engineA.syncGroup(created.group.groupId)).status).toBe('synced');
      expect((await otherTab.loadGroupState(created.group.groupId))?.state.name).toBe('Fresh edit');
      expect(server.groups.get(created.group.groupId)?.events).toHaveLength(4);
    } finally {
      sharedTabStorage.close();
    }
  });

  it('retries a delayed pull after another tab adopts a different history from a common prefix', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Common prefix',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineB.openGroupFromSecret(created.keys.secret);
    await engineB.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Old history' },
      },
      0,
    );
    await engineB.syncGroup(created.group.groupId);

    const sharedTabStorage = await openFsplitStorage(storageNameA);
    try {
      const baseApi = new FetchApiClient({
        fetchFn: server.fetchFn,
        baseUrl: 'https://fsplit.test',
      });
      let releasePage: (() => void) | undefined;
      let signalFetched: (() => void) | undefined;
      const fetched = new Promise<void>((resolve) => {
        signalFetched = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releasePage = resolve;
      });
      let delayed = false;
      const delayedApi: FsplitApiClient = {
        createGroup: (groupId, token, events) => baseApi.createGroup(groupId, token, events),
        async listEvents(groupId, token, afterSeq, limit, knownPosition) {
          const page = await baseApi.listEvents(groupId, token, afterSeq, limit, knownPosition);
          if (!delayed) {
            delayed = true;
            signalFetched?.();
            await gate;
          }
          return page;
        },
        appendEvents: (groupId, token, events, knownPosition) =>
          baseApi.appendEvents(groupId, token, events, knownPosition),
        fetchMeta: () => baseApi.fetchMeta(),
      };
      const delayedEngine = new SyncEngine({ storage: storageA, api: delayedApi });
      const otherTab = new SyncEngine({ storage: sharedTabStorage, api: baseApi });
      const delayedSync = delayedEngine.syncGroup(created.group.groupId);
      await fetched;

      const serverGroup = server.groups.get(created.group.groupId);
      if (!serverGroup) throw new Error('Expected the server group.');
      serverGroup.events.splice(3);
      for (const [seq, name] of [
        [4, 'Restored history'],
        [5, 'Latest server state'],
      ] as const) {
        const envelope = await encryptEvent(created.keys, crypto.randomUUID(), {
          type: 'group.meta.update',
          data: { name },
        });
        serverGroup.events.push({ ...envelope, seq, seqMark: mockSeqMark(seq, 3_000) });
      }
      expect((await otherTab.syncGroup(created.group.groupId)).status).toBe('synced');
      await otherTab.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Pending edit' },
        },
        0,
      );

      releasePage?.();
      expect((await delayedSync).status).toBe('synced');
      expect((await storageA.getGroup(created.group.groupId))?.historyGeneration ?? 0).toBe(0);
      expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
      expect(await storageA.listConfirmedEvents(created.group.groupId)).toEqual(
        serverGroup.events.map((event) => ({ ...event, groupId: created.group.groupId })),
      );
      expect((await delayedEngine.loadGroupState(created.group.groupId))?.state.name).toBe(
        'Pending edit',
      );
      expect((await delayedEngine.syncGroup(created.group.groupId)).status).toBe('synced');
      expect(await storageA.listConfirmedEvents(created.group.groupId)).toEqual(
        serverGroup.events.map((event) => ({ ...event, groupId: created.group.groupId })),
      );
    } finally {
      sharedTabStorage.close();
    }
  });

  it('enforces the 32 active participant boundary', async () => {
    const thirtyTwoNames = Array.from({ length: 32 }, (_, idx) => `Participant ${idx + 1}`);
    const created = await engineA.createLocalGroup({
      name: 'Max Participants Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: thirtyTwoNames,
      selfParticipantIndex: 0,
    });
    expect(created.state.activeParticipants).toHaveLength(32);
    expect(created.pendingCount).toBe(33);

    const thirtyThreeNames = Array.from({ length: 33 }, (_, idx) => `Participant ${idx + 1}`);
    await expect(
      engineA.createLocalGroup({
        name: 'Too Many Participants',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: thirtyThreeNames,
        selfParticipantIndex: 0,
      }),
    ).rejects.toThrow(/between 2 and 32/);
  });

  it('batches > 40 offline events across multiple push requests and handles paginated pulls', async () => {
    const smallBatchApi = new FetchApiClient({
      fetchFn: server.fetchFn,
      baseUrl: 'https://fsplit.test',
    });
    const customEngineA = new SyncEngine({
      storage: storageA,
      api: smallBatchApi,
      pushBatchSize: 2,
      pullLimit: 2,
    });
    const customEngineB = new SyncEngine({
      storage: storageB,
      api: smallBatchApi,
      pushBatchSize: 2,
      pullLimit: 2,
    });

    // 1 group.init + 4 participants = 5 events -> requires 3 push requests with batch size 2.
    const created = await customEngineA.createLocalGroup({
      name: 'Big Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['P1', 'P2', 'P3', 'P4'],
      selfParticipantIndex: 0,
    });

    const syncA = await customEngineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 5,
      lastSyncedSeq: 5,
    });

    // Opening on device B pulls 5 events across 3 paginated GET requests (limit=2).
    const openedB = await customEngineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    if (openedB.status === 'opened') {
      expect(openedB.state.activeParticipants).toHaveLength(4);
      expect(openedB.group.lastSyncedSeq).toBe(5);
    }
  });

  it('splits 41 offline events into 40 + 1 with default push limits and paginates pulls at 200', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Default Limits Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    // Push 41 events using default SyncEngine settings -> must split into 40 + 1.
    server.recordedPushRequests.length = 0;
    const fortyOneRenames: DomainEventPayload[] = Array.from({ length: 41 }, (_, idx) => ({
      type: 'group.meta.update',
      data: { name: `Batch Rename ${idx + 1}` },
    }));
    await engineA.enqueueGroupEvents(created.group.groupId, fortyOneRenames, 0);

    const pushOutcome = await engineA.syncGroup(created.group.groupId);
    expect(pushOutcome).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 41,
      lastSyncedSeq: 44,
    });
    expect(server.recordedPushRequests).toMatchObject([
      { eventCount: 40, status: 200 },
      { eventCount: 1, status: 200 },
    ]);

    // Add 157 more events to reach 201 total events, then pull with default limit (200).
    const remainingRenames: DomainEventPayload[] = Array.from({ length: 157 }, (_, idx) => ({
      type: 'group.meta.update',
      data: { name: `Final Rename ${idx + 1}` },
    }));
    await engineA.enqueueGroupEvents(created.group.groupId, remainingRenames, 0);
    const secondSync = await engineA.syncGroup(created.group.groupId);
    expect(secondSync).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 157,
      lastSyncedSeq: 201,
    });

    server.recordedPullLimits.length = 0;
    const openedB = await engineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    if (openedB.status === 'opened') {
      expect(openedB.group.lastSyncedSeq).toBe(201);
      expect(openedB.state.name).toBe('Final Rename 157');
    }
    expect(server.recordedPullLimits).toEqual([200, 200]);

    expect((await storageB.getProjection(created.group.groupId))?.projectedSeq).toBe(201);

    // Cold reload after openGroupFromSecret hits the persisted snapshot with zero decryptions.
    const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt');
    const coldEngineB = new SyncEngine({
      storage: storageB,
      api: new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' }),
    });
    const coldLoadedB = await coldEngineB.loadGroupState(created.group.groupId);
    expect(decryptSpy).toHaveBeenCalledTimes(0);
    expect(coldLoadedB?.state.name).toBe('Final Rename 157');
  });

  it.each(['open', 'sync'] as const)(
    'keeps an imported group uninitialized when its %s is interrupted after one page',
    async (operation) => {
      const created = await engineA.createLocalGroup({
        name: 'Interrupted import',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engineA.syncGroup(created.group.groupId);
      await importLinksIntoStorage(
        storageB,
        JSON.stringify({
          format: LINKS_EXPORT_FORMAT,
          version: LINKS_EXPORT_VERSION,
          origin: 'https://fsplit.test',
          exportedAt: '2026-08-03T10:00:00Z',
          groups: [
            {
              name: created.group.cachedName,
              v: LINKS_EXPORT_VERSION,
              secret: created.keys.secret,
              selfParticipantId: created.group.selfParticipantId,
            },
          ],
        }),
        'https://fsplit.test',
      );

      const baseApi = new FetchApiClient({
        fetchFn: server.fetchFn,
        baseUrl: 'https://fsplit.test',
      });
      let interrupted = false;
      const api: FsplitApiClient = {
        createGroup: (groupId, token, events) => baseApi.createGroup(groupId, token, events),
        async listEvents(groupId, token, afterSeq, limit, knownPosition) {
          if (afterSeq > 0 && !interrupted) {
            interrupted = true;
            throw new ApiError('network', null, 'network_error', 'Connection interrupted.');
          }
          return baseApi.listEvents(groupId, token, afterSeq, limit, knownPosition);
        },
        appendEvents: (groupId, token, events, knownPosition) =>
          baseApi.appendEvents(groupId, token, events, knownPosition),
        fetchMeta: () => baseApi.fetchMeta(),
      };
      const engine = new SyncEngine({ storage: storageB, api, pullLimit: 2 });
      const stage = vi.spyOn(storageB, 'stageConfirmedEvents');
      const discard = vi.spyOn(storageB, 'discardStagedEvents');
      const failed =
        operation === 'open'
          ? await engine.openGroupFromSecret(created.keys.secret)
          : await engine.syncGroup(created.group.groupId);
      expect(failed.status).toBe('offline_or_error');
      expect(stage).toHaveBeenCalledTimes(1);
      expect(stage.mock.calls[0]?.[2]).toHaveLength(2);
      expect(discard).toHaveBeenCalledTimes(1);
      expect((await storageB.getGroup(created.group.groupId))?.lastSyncedSeq).toBe(0);
      expect(await storageB.listConfirmedEvents(created.group.groupId)).toEqual([]);
      expect(await storageB.getProjection(created.group.groupId)).toBeUndefined();
      await expect(
        engine.enqueueGroupEvent(
          created.group.groupId,
          {
            type: 'group.meta.update',
            data: { name: 'Not initialized' },
          },
          0,
        ),
      ).rejects.toMatchObject({ code: 'group_read_only' });

      expect(await engine.syncGroup(created.group.groupId)).toMatchObject({
        status: 'synced',
        pulledCount: 3,
        lastSyncedSeq: 3,
      });
      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.state).toEqual(created.state);
      expect(loaded?.group.selfParticipantId).toBe(created.group.selfParticipantId);
      expect(await storageB.listConfirmedEvents(created.group.groupId)).toHaveLength(3);
    },
  );

  it('refuses to initialize an imported group without a valid group.init', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Invalid imported history',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await importLinksIntoStorage(
      storageB,
      JSON.stringify({
        format: LINKS_EXPORT_FORMAT,
        version: LINKS_EXPORT_VERSION,
        origin: 'https://fsplit.test',
        exportedAt: '2026-08-03T10:00:00Z',
        groups: [
          { name: created.group.cachedName, v: LINKS_EXPORT_VERSION, secret: created.keys.secret },
        ],
      }),
      'https://fsplit.test',
    );
    const serverGroup = server.groups.get(created.group.groupId);
    const first = serverGroup?.events[0];
    if (!serverGroup || !first) throw new Error('Expected the server history.');
    const invalidInit = await encryptEvent(created.keys, crypto.randomUUID(), {
      type: 'participant.upsert',
      data: { participantId: crypto.randomUUID(), name: 'No initialization' },
    });
    serverGroup.events[0] = { ...invalidInit, seq: first.seq, seqMark: first.seqMark };

    expect((await engineB.openGroupFromSecret(created.keys.secret)).status).toBe('corrupted');
    await expect(engineB.syncGroup(created.group.groupId)).rejects.toThrow(/initialization/i);
    expect((await storageB.getGroup(created.group.groupId))?.lastSyncedSeq).toBe(0);
    expect(await storageB.listConfirmedEvents(created.group.groupId)).toEqual([]);
  });

  it('preserves an existing cursor-zero outbox while initializing the confirmed history', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Pending imported edit',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    const pending = await encryptEvent(created.keys, crypto.randomUUID(), {
      type: 'group.meta.update',
      data: { name: 'Preserved edit' },
    });
    await storageB.createLocalGroup(
      {
        ...created.group,
        status: 'active',
        lastSyncedSeq: 0,
      },
      [pending],
    );

    expect(await engineB.syncGroup(created.group.groupId)).toMatchObject({
      status: 'synced',
      pulledCount: 3,
      pushedCount: 1,
      lastSyncedSeq: 4,
    });
    expect((await engineB.loadGroupState(created.group.groupId))?.state.name).toBe(
      'Preserved edit',
    );
    expect(server.groups.get(created.group.groupId)?.events.at(-1)?.eventId).toBe(pending.eventId);
  });

  it('does not recreate an imported group deleted while its initial download is in progress', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Deleted during import',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await importLinksIntoStorage(
      storageB,
      JSON.stringify({
        format: LINKS_EXPORT_FORMAT,
        version: LINKS_EXPORT_VERSION,
        origin: 'https://fsplit.test',
        exportedAt: '2026-08-03T10:00:00Z',
        groups: [
          { name: created.group.cachedName, v: LINKS_EXPORT_VERSION, secret: created.keys.secret },
        ],
      }),
      'https://fsplit.test',
    );

    let releaseSave: (() => void) | undefined;
    let signalSave: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => {
      signalSave = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const save = storageB.saveOpenedRemoteGroup.bind(storageB);
    vi.spyOn(storageB, 'saveOpenedRemoteGroup').mockImplementation(async (...args) => {
      signalSave?.();
      await gate;
      return save(...args);
    });
    const opening = engineB.openGroupFromSecret(created.keys.secret);
    await waiting;
    await storageB.deleteGroup(created.group.groupId);
    releaseSave?.();
    await expect(opening).rejects.toBeInstanceOf(StaleSyncError);
    expect(await storageB.getGroup(created.group.groupId)).toBeUndefined();
    expect(await storageB.listConfirmedEvents(created.group.groupId)).toEqual([]);
  });

  it('uses the committed projection when another tab completes a different rebuild first', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Before restore',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      { type: 'group.meta.update', data: { name: 'Old rebuild' } },
      0,
    );
    await engineA.syncGroup(created.group.groupId);
    await storageA.beginHistoryRebuild(created.group.groupId, 0);

    const otherStorage = await openFsplitStorage(storageNameA);
    const otherEngine = new SyncEngine({
      storage: otherStorage,
      api: new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' }),
    });
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    const firstReady = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const complete = storageA.completeHistoryRebuild.bind(storageA);
    vi.spyOn(storageA, 'completeHistoryRebuild').mockImplementation(async (...args) => {
      signalFirst();
      await firstGate;
      return complete(...args);
    });
    const firstSync = engineA.syncGroup(created.group.groupId);
    try {
      await firstReady;
      const serverGroup = server.groups.get(created.group.groupId);
      if (!serverGroup) throw new Error('Expected the server history.');
      const replacement = await encryptEvent(created.keys, crypto.randomUUID(), {
        type: 'group.meta.update',
        data: { name: 'New rebuild' },
      });
      serverGroup.events[3] = { ...replacement, seq: 4, seqMark: mockSeqMark(4, 100_000) };

      expect(await otherEngine.syncGroup(created.group.groupId)).toMatchObject({
        status: 'synced',
        historyRebuilt: true,
      });
      releaseFirst();
      expect(await firstSync).toMatchObject({ status: 'synced', lastSyncedSeq: 4 });
      expect((await engineA.loadGroupState(created.group.groupId))?.state.name).toBe('New rebuild');
      expect((await storageA.listConfirmedEvents(created.group.groupId)).at(-1)?.eventId).toBe(
        replacement.eventId,
      );
    } finally {
      releaseFirst();
      await firstSync;
      otherStorage.close();
    }
  });

  it('opens an imported 5,000-event history pagewise and rebuilds an equivalent projection', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Large paged history',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.enqueueGroupEvents(
      created.group.groupId,
      Array.from({ length: 4_997 }, (_, index) => ({
        type: 'group.meta.update' as const,
        data: { name: `Rename ${index + 1}` },
      })),
      0,
    );
    const pushed = await engineA.syncGroup(created.group.groupId);
    expect(pushed).toMatchObject({ status: 'synced', lastSyncedSeq: 5_000 });

    await importLinksIntoStorage(
      storageB,
      JSON.stringify({
        format: LINKS_EXPORT_FORMAT,
        version: LINKS_EXPORT_VERSION,
        origin: 'https://fsplit.test',
        exportedAt: '2026-08-03T10:00:00Z',
        groups: [
          { name: created.group.cachedName, v: LINKS_EXPORT_VERSION, secret: created.keys.secret },
        ],
      }),
      'https://fsplit.test',
    );
    const stage = vi.spyOn(storageB, 'stageConfirmedEvents');
    const fullHistoryRead = vi.spyOn(storageB, 'listConfirmedEvents');
    const openProgress: { processedEvents: number; totalEvents?: number }[] = [];
    const opened = await engineB.openGroupFromSecret(created.keys.secret, (progress) => {
      openProgress.push(progress);
    });
    expect(opened.status).toBe('existing');
    expect(openProgress.at(-1)).toEqual({ processedEvents: 5_000, totalEvents: 5_000 });
    expect(stage).toHaveBeenCalledTimes(25);
    expect(stage.mock.calls.every(([, , events]) => events.length <= 200)).toBe(true);

    const originalProjection = await engineA.loadGroupState(created.group.groupId);
    expect((await engineB.loadGroupState(created.group.groupId))?.state).toEqual(
      originalProjection?.state,
    );
    expect(fullHistoryRead).not.toHaveBeenCalled();

    const serverGroup = server.groups.get(created.group.groupId);
    const lastEvent = serverGroup?.events.at(-1);
    expect(lastEvent).toBeDefined();
    if (!serverGroup || !lastEvent) return;
    serverGroup.events[serverGroup.events.length - 1] = {
      ...lastEvent,
      seqMark: mockSeqMark(lastEvent.seq, 100_000),
    };

    const rebuildProgress: number[] = [];
    const unsubscribe = engineB.subscribeHistoryProgress((groupId, progress) => {
      if (groupId === created.group.groupId && progress) {
        rebuildProgress.push(progress.processedEvents);
      }
    });
    const rebuilt = await engineB.syncGroup(created.group.groupId);
    unsubscribe();

    expect(rebuilt).toMatchObject({
      status: 'synced',
      historyRebuilt: true,
      pulledCount: 5_000,
      lastSyncedSeq: 5_000,
    });
    expect(rebuildProgress.at(-1)).toBe(5_000);
    expect((await engineB.loadGroupState(created.group.groupId))?.state).toEqual(
      originalProjection?.state,
    );
  }, 30_000);

  it('splits push batches below the 128 KiB body limit', async () => {
    const participantNames = Array.from({ length: 32 }, (_, idx) => `Participant ${idx + 1}`);
    const created = await engineA.createLocalGroup({
      name: 'Large Batch Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames,
      selfParticipantIndex: 0,
    });

    const initialSync = await engineA.syncGroup(created.group.groupId);
    expect(initialSync.status).toBe('synced');

    // Reset recorded push history before enqueueing < 40 large events whose combined body exceeds 128 KiB.
    server.recordedPushRequests.length = 0;

    const participantIds = created.state.activeParticipants.map((p) => p.participantId);
    const largePayloads: DomainEventPayload[] = Array.from({ length: 25 }, (_, idx) => ({
      type: 'entry.upsert',
      data: {
        entryId: crypto.randomUUID(),
        kind: 'expense',
        description: `Large Expense ${String(idx + 1).padStart(2, '0')} ${'x'.repeat(180)}`,
        date: '2026-08-03',
        amount: 3200,
        payers: participantIds.map((participantId) => ({ participantId, amount: 100 })),
        split: {
          mode: 'exact',
          participants: participantIds.map((participantId) => ({ participantId, amount: 100 })),
        },
        updatedAt: '2026-08-03T10:00:00Z',
      },
    }));

    const outbox = await engineA.enqueueGroupEvents(created.group.groupId, largePayloads, 0);
    // Sanity check: all 25 events fit under the 40-event cap but exceed the 128 KiB HTTP body limit if sent unsplit.
    expect(outbox).toHaveLength(25);
    expect(measurePushBodyBytes(outbox)).toBeGreaterThan(SERVER_MAX_BODY_BYTES);

    const syncOutcome = await engineA.syncGroup(created.group.groupId);
    expect(syncOutcome).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 25,
      lastSyncedSeq: 33 + 25,
    });

    expect(server.recordedPushRequests.length).toBeGreaterThan(1);
    for (const req of server.recordedPushRequests) {
      expect(req.status).toBe(200);
      expect(req.bytes).toBeLessThanOrEqual(MAX_PUSH_BODY_BYTES);
      expect(req.bytes).toBeLessThan(SERVER_MAX_BODY_BYTES);
    }
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(0);
    expect(server.groups.get(created.group.groupId)?.events).toHaveLength(33 + 25);
  });

  it('recovers cleanly from a dropped push response via idempotent retry and outbox deduplication', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Retry Test',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    // Server persists creation, then drops the network connection before client sees 201.
    server.failNextPushAfterWrite = true;
    const failed = await engineA.syncGroup(created.group.groupId);
    expect(failed.status).toBe('offline_or_error');
    expect((await storageA.getGroup(created.group.groupId))?.status).toBe('local_pending');

    // Retry succeeds idempotently (200 OK) without duplicating events.
    const retried = await engineA.syncGroup(created.group.groupId);
    expect(retried).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 3,
      lastSyncedSeq: 3,
    });
    expect(server.groups.get(created.group.groupId)?.events).toHaveLength(3);
  });

  it('handles 409 group_conflict as conflict outcome', async () => {
    server.offline = true;
    const created = await engineA.createLocalGroup({
      name: 'Conflicting Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    expect(created.group.status).toBe('local_pending');
    expect(created.pendingCount).toBe(3);

    // Pre-populate the same groupId on the server with a different access token and init event
    // so POST /api/v1/groups responds with 409 group_conflict.
    server.groups.set(created.group.groupId, {
      accessToken: 'different-server-access-token',
      events: [
        {
          seq: 1,
          seqMark: mockSeqMark(1),
          eventId: crypto.randomUUID(),
          v: 1,
          iv: 'AAAAAAAAAAAAAAAA',
          payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        },
      ],
      expired: false,
    });
    server.recordedPushRequests.length = 0;
    server.offline = false;

    const outcome = await engineA.syncGroup(created.group.groupId);
    expect(outcome.status).toBe('conflict');
    if (outcome.status === 'conflict') {
      expect(outcome.groupStatus).toBe('local_pending');
      expect(outcome.pendingCount).toBe(3);
      expect(outcome.error).toBeInstanceOf(ApiError);
      expect(outcome.error.kind).toBe('http');
      expect(outcome.error.status).toBe(409);
      expect(outcome.error.code).toBe('group_conflict');
      expect(outcome.error.isConflict).toBe(true);
    }

    expect(server.recordedPushRequests).toMatchObject([
      { path: '/api/v1/groups', eventCount: 3, status: 409 },
    ]);

    // Local group remains in local_pending with its outbox intact and readable.
    const stored = await storageA.getGroup(created.group.groupId);
    expect(stored?.status).toBe('local_pending');
    expect(stored?.lastSyncedSeq).toBe(0);
    expect(await storageA.countOutboxEvents(created.group.groupId)).toBe(3);
    expect(await storageA.listConfirmedEvents(created.group.groupId)).toEqual([]);

    const loaded = await engineA.loadGroupState(created.group.groupId);
    expect(loaded?.state.initialized).toBe(true);
    expect(loaded?.state.name).toBe('Conflicting Group');
    expect(loaded?.pendingCount).toBe(3);
  });

  it('transitions active group permanently to expired on 404 (zombie-group protection) with no further requests', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Expiring Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    // Server expires the group.
    const serverGroup = server.groups.get(created.group.groupId);
    if (serverGroup) {
      serverGroup.expired = true;
    }

    // Client creates a late offline edit, then tries to sync.
    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Late Offline Rename' },
      },
      0,
    );

    const expiredOutcome = await engineA.syncGroup(created.group.groupId);
    expect(expiredOutcome).toEqual({ status: 'expired', groupStatus: 'expired' });
    expect((await storageA.getGroup(created.group.groupId))?.status).toBe('expired');

    // Subsequent sync performs zero network requests.
    const countBefore = server.requestCount;
    const secondOutcome = await engineA.syncGroup(created.group.groupId);
    expect(secondOutcome).toEqual({ status: 'expired', groupStatus: 'expired' });
    expect(server.requestCount).toBe(countBefore);

    // Local data remains permanently readable, while further writes are rejected.
    const loaded = await engineA.loadGroupState(created.group.groupId);
    expect(loaded?.state.initialized).toBe(true);
    await expect(
      engineA.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Should Fail' },
        },
        0,
      ),
    ).rejects.toThrow();
  });

  it('treats 404 on active group with lastSyncedSeq 0 as retryable', async () => {
    // Device A creates a group while offline so it stays local_pending and does not exist on the server yet.
    server.offline = true;
    const created = await engineA.createLocalGroup({
      name: 'Pending Import Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    expect(created.group.status).toBe('local_pending');

    // Device B is online and imports the exported group link (stored as active with lastSyncedSeq: 0).
    server.offline = false;
    const exportJson = JSON.stringify({
      format: LINKS_EXPORT_FORMAT,
      version: LINKS_EXPORT_VERSION,
      origin: 'https://fsplit.test',
      exportedAt: '2026-08-03T10:00:00Z',
      groups: [
        {
          name: created.group.cachedName,
          v: LINKS_EXPORT_VERSION,
          secret: created.keys.secret,
          selfParticipantId: created.group.selfParticipantId,
        },
      ],
    });
    const imported = await importLinksIntoStorage(storageB, exportJson, 'https://fsplit.test');
    expect(imported).toEqual({
      ok: true,
      importedGroupIds: [created.group.groupId],
      importedCount: 1,
      skippedCount: 0,
    });

    const beforeSyncB = await storageB.getGroup(created.group.groupId);
    expect(beforeSyncB?.status).toBe('active');
    expect(beforeSyncB?.lastSyncedSeq).toBe(0);

    // First sync on Device B hits 404 because Device A has not synced yet -> must remain active & retryable.
    const firstSyncB = await engineB.syncGroup(created.group.groupId);
    expect(firstSyncB.status).toBe('offline_or_error');
    if (firstSyncB.status === 'offline_or_error') {
      expect(firstSyncB.groupStatus).toBe('active');
      expect(firstSyncB.pendingCount).toBe(0);
      expect(firstSyncB.error.isNotFound).toBe(true);
    }

    const after404B = await storageB.getGroup(created.group.groupId);
    expect(after404B?.status).toBe('active');
    expect(after404B?.lastSyncedSeq).toBe(0);

    // Device A comes online and syncs the group to the server.
    const syncA = await engineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 3,
      lastSyncedSeq: 3,
    });

    // Retry on Device B now succeeds and hydrates confirmed events and cached metadata.
    const retrySyncB = await engineB.syncGroup(created.group.groupId);
    expect(retrySyncB).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 3,
      pushedCount: 0,
      lastSyncedSeq: 3,
    });

    const afterRetryB = await storageB.getGroup(created.group.groupId);
    expect(afterRetryB?.status).toBe('active');
    expect(afterRetryB?.lastSyncedSeq).toBe(3);
    expect(afterRetryB?.cachedName).toBe('Pending Import Group');
    expect(afterRetryB?.cachedCurrency).toBe('EUR');
    expect(afterRetryB?.selfParticipantId).toBe(created.group.selfParticipantId);

    const loadedB = await engineB.loadGroupState(created.group.groupId);
    expect(loadedB?.state.initialized).toBe(true);
    expect(loadedB?.state.name).toBe('Pending Import Group');
    expect(loadedB?.state.activeParticipants).toHaveLength(2);

    // Once lastSyncedSeq > 0, a later 404 still transitions the group permanently to expired.
    const serverGroup = server.groups.get(created.group.groupId);
    if (serverGroup) {
      serverGroup.expired = true;
    }
    const expiredB = await engineB.syncGroup(created.group.groupId);
    expect(expiredB).toEqual({ status: 'expired', groupStatus: 'expired' });
    expect((await storageB.getGroup(created.group.groupId))?.status).toBe('expired');
  });

  it('triggers post-pull when concurrent remote writes land between pull and push', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Concurrent Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineB.openGroupFromSecret(created.keys.secret);

    await engineA.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Renamed By A' },
      },
      0,
    );
    await engineB.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Renamed By B' },
      },
      0,
    );

    // Intercept Device B's first GET so Device A sneaks a push in right after B's pull completes.
    let injected = false;
    const raceFetch: typeof fetch = async (input, init) => {
      const response = await server.fetchFn(input, init);
      const url = typeof input === 'string' ? input : input.toString();
      if (!injected && (init?.method ?? 'GET') === 'GET' && url.includes('/events')) {
        injected = true;
        await engineA.syncGroup(created.group.groupId);
      }
      return response;
    };

    const raceEngineB = new SyncEngine({
      storage: storageB,
      api: new FetchApiClient({ fetchFn: raceFetch, baseUrl: 'https://fsplit.test' }),
    });

    const outcomeB = await raceEngineB.syncGroup(created.group.groupId);
    expect(outcomeB).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 1,
      pushedCount: 1,
      lastSyncedSeq: 5,
    });

    const confirmedB = await storageB.listConfirmedEvents(created.group.groupId);
    expect(confirmedB.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);

    // Device B's pushed rename (seq 5) won LWW over Device A's post-pulled rename (seq 4).
    expect((await storageB.getGroup(created.group.groupId))?.cachedName).toBe('Renamed By B');
    expect((await raceEngineB.loadGroupState(created.group.groupId))?.state.name).toBe(
      'Renamed By B',
    );
  });
  it('propagates ApiError on HTTP failures properly', async () => {
    const api = new FetchApiClient({
      fetchFn: async () =>
        new Response(JSON.stringify({ error: { code: 'payload_too_large', message: 'Too big' } }), {
          status: 413,
          headers: { 'Content-Type': 'application/json' },
        }),
      baseUrl: 'https://fsplit.test',
    });

    await expect(api.fetchMeta()).rejects.toMatchObject<Partial<ApiError>>({
      kind: 'http',
      status: 413,
      code: 'payload_too_large',
    });
  });
});
