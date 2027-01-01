import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptEvent } from '../crypto';
import {
  projectGroupState,
  PROJECTION_VERSION,
  type ConfirmedDomainEvent,
  type DomainEventPayload,
} from '../domain';
import { FsplitStorage, openFsplitStorage } from '../storage';
import { FetchApiClient, SyncEngine } from './index';
import { MockServer, mockSeqMark, nextDbName } from './syncTestFixtures';
describe('SyncEngine lifecycle & synchronization', () => {
  let server: MockServer;
  let storageA: FsplitStorage;
  let storageB: FsplitStorage;
  let engineA: SyncEngine;
  let engineB: SyncEngine;

  beforeEach(async () => {
    server = new MockServer();
    storageA = await openFsplitStorage(nextDbName());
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

  it('persists marks for corrupt confirmed events while skipping them during projection', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Corrupt Pull Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);
    await engineB.openGroupFromSecret(created.keys.secret);

    // Inject an undecryptable confirmed event at seq 4 on the server.
    const serverGroup = server.groups.get(created.group.groupId);
    expect(serverGroup).toBeDefined();
    serverGroup?.events.push({
      seq: 4,
      seqMark: mockSeqMark(4),
      eventId: crypto.randomUUID(),
      v: 1,
      iv: 'AAAAAAAAAAAAAAAA',
      payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    });

    // Device B pushes a valid rename (seq 5) after storing seq 4's mark.
    await engineB.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'After Corrupt Event' },
      },
      0,
    );
    const syncB = await engineB.syncGroup(created.group.groupId);
    expect(syncB).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 1,
      pushedCount: 1,
      lastSyncedSeq: 5,
      skippedCorruptCount: 1,
    });

    // Device A pulls seq 4 (corrupt, skipped in projection) and seq 5 (valid).
    const syncA = await engineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 2,
      pushedCount: 0,
      lastSyncedSeq: 5,
      skippedCorruptCount: 1,
    });

    // Corrupt seq 4 is persisted with its mark while lastSyncedSeq advances to 5.
    const confirmedA = await storageA.listConfirmedEvents(created.group.groupId);
    expect(confirmedA.map((ev) => ev.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await storageA.getGroup(created.group.groupId))?.lastSyncedSeq).toBe(5);

    const loadedA = await engineA.loadGroupState(created.group.groupId);
    expect(loadedA?.state.name).toBe('After Corrupt Event');
    expect(loadedA?.skippedCorruptCount).toBe(1);

    // Follow-up sync must not re-fetch or loop on the skipped event.
    const followUp = await engineA.syncGroup(created.group.groupId);
    expect(followUp).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 0,
      lastSyncedSeq: 5,
    });
  });

  it('continues paginated pull across a page containing only corrupt events', async () => {
    const api = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
    const paginatedEngineA = new SyncEngine({ storage: storageA, api, pullLimit: 2 });
    const paginatedEngineB = new SyncEngine({ storage: storageB, api, pullLimit: 2 });

    const created = await paginatedEngineA.createLocalGroup({
      name: 'Paginated Corrupt',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await paginatedEngineA.syncGroup(created.group.groupId);
    await paginatedEngineB.openGroupFromSecret(created.keys.secret);

    // Fill an entire pull page (seq 4 and 5) with corrupt events, followed by valid seq 6.
    const serverGroup = server.groups.get(created.group.groupId);
    serverGroup?.events.push(
      {
        seq: 4,
        seqMark: mockSeqMark(4),
        eventId: crypto.randomUUID(),
        v: 1,
        iv: 'AAAAAAAAAAAAAAAA',
        payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      {
        seq: 5,
        seqMark: mockSeqMark(5),
        eventId: crypto.randomUUID(),
        v: 1,
        iv: 'AAAAAAAAAAAAAAAA',
        payload: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      },
    );

    await paginatedEngineB.enqueueGroupEvent(
      created.group.groupId,
      {
        type: 'group.meta.update',
        data: { name: 'Page 2 Survived' },
      },
      0,
    );
    await paginatedEngineB.syncGroup(created.group.groupId);

    const syncA = await paginatedEngineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 3,
      pushedCount: 0,
      lastSyncedSeq: 6,
      skippedCorruptCount: 2,
    });

    const confirmedA = await storageA.listConfirmedEvents(created.group.groupId);
    expect(confirmedA.map((ev) => ev.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await paginatedEngineA.loadGroupState(created.group.groupId))?.state.name).toBe(
      'Page 2 Survived',
    );
  });

  it('opens a remote group while skipping corrupt follow-up events, and rejects corrupted group.init without persisting', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Remote Partial Corrupt',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    const serverGroup = server.groups.get(created.group.groupId);
    serverGroup?.events.push({
      seq: 4,
      seqMark: mockSeqMark(4),
      eventId: crypto.randomUUID(),
      v: 1,
      iv: 'AAAAAAAAAAAAAAAA',
      payload: 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
    });

    // Opening with valid group.init + corrupt seq 4 succeeds and keeps its history mark.
    const openedB = await engineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    if (openedB.status === 'opened') {
      expect(openedB.state.name).toBe('Remote Partial Corrupt');
      expect(openedB.group.lastSyncedSeq).toBe(4);
      expect(openedB.skippedCorruptCount).toBe(1);
    }
    expect((await storageB.listConfirmedEvents(created.group.groupId)).map((ev) => ev.seq)).toEqual(
      [1, 2, 3, 4],
    );

    // Corrupting group.init (seq 1) must reject first open as corrupted without persisting.
    const brokenCreated = await engineA.createLocalGroup({
      name: 'Broken Init',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(brokenCreated.group.groupId);
    const brokenServerGroup = server.groups.get(brokenCreated.group.groupId);
    if (brokenServerGroup?.events[0]) {
      brokenServerGroup.events[0] = {
        ...brokenServerGroup.events[0],
        payload: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE',
      };
    }

    const corruptedRes = await engineB.openGroupFromSecret(brokenCreated.keys.secret);
    expect(corruptedRes.status).toBe('corrupted');
    expect(await storageB.getGroup(brokenCreated.group.groupId)).toBeUndefined();
  });

  it('defensively skips pre-existing corrupt confirmed events in IndexedDB during loadGroupState', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Preexisting Corrupt',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    // Simulate a legacy corrupt event already present in IndexedDB.
    await storageA.applyPulledEvents(
      created.group.groupId,
      [
        {
          groupId: created.group.groupId,
          seq: 4,
          seqMark: mockSeqMark(4),
          eventId: crypto.randomUUID(),
          v: 1,
          iv: 'AAAAAAAAAAAAAAAA',
          payload: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
        },
      ],
      4,
      1_800_000_000,
    );

    const loaded = await engineA.loadGroupState(created.group.groupId);
    expect(loaded).toBeDefined();
    expect(loaded?.state.initialized).toBe(true);
    expect(loaded?.state.name).toBe('Preexisting Corrupt');
    expect(loaded?.skippedCorruptCount).toBe(1);
  });

  it('openGroupFromSecret does not clear selfParticipantId', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Multi-Tab Trip',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    await engineA.syncGroup(created.group.groupId);

    const samId = created.state.activeParticipants[1]?.participantId;
    expect(samId).toBeDefined();
    if (!samId) return;

    // Simulate another tab on Device B saving the group and setting selfParticipantId
    // while this tab's initial pull is still in flight.
    let injected = false;
    const raceFetch: typeof fetch = async (input, init) => {
      const response = await server.fetchFn(input, init);
      const url = typeof input === 'string' ? input : input.toString();
      if (!injected && (init?.method ?? 'GET') === 'GET' && url.includes('/events')) {
        injected = true;
        await storageB.putGroup({
          groupId: created.group.groupId,
          secret: created.keys.secret,
          status: 'active',
          lastSyncedSeq: 3,
          lastActivityAt: null,
          cachedName: 'Multi-Tab Trip',
          cachedCurrency: 'EUR',
          lastOpenedAt: 1_000,
          selfParticipantId: samId,
        });
      }
      return response;
    };

    const raceEngineB = new SyncEngine({
      storage: storageB,
      api: new FetchApiClient({ fetchFn: raceFetch, baseUrl: 'https://fsplit.test' }),
      now: () => 2_000,
    });

    const result = await raceEngineB.openGroupFromSecret(created.keys.secret);
    expect(result.status).toBe('existing');
    if (result.status !== 'existing') return;

    expect(result.group.selfParticipantId).toBe(samId);
    expect(result.group.lastOpenedAt).toBe(2_000);

    const persisted = await storageB.getGroup(created.group.groupId);
    expect(persisted?.selfParticipantId).toBe(samId);
    expect(persisted?.lastOpenedAt).toBe(2_000);
  });

  it('avoids re-decrypting confirmed events on sync/reload and updates cachedName directly from pull delta', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Original Trip',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    const groupId = created.group.groupId;
    const [alex, sam] = created.state.activeParticipants;
    expect(alex).toBeDefined();
    expect(sam).toBeDefined();
    if (!alex || !sam) return;

    const expensePayloads: DomainEventPayload[] = Array.from({ length: 5 }, (_, idx) => ({
      type: 'entry.upsert',
      data: {
        entryId: crypto.randomUUID(),
        kind: 'expense',
        description: `Expense ${idx + 1}`,
        date: '2026-08-10',
        amount: 1000,
        payers: [{ participantId: alex.participantId, amount: 1000 }],
        split: {
          mode: 'equal',
          participants: [
            { participantId: alex.participantId },
            { participantId: sam.participantId },
          ],
        },
        updatedAt: '2026-08-10T12:00:00Z',
      },
    }));
    await engineA.enqueueGroupEvents(groupId, expensePayloads, 0);
    expect((await engineA.syncGroup(groupId)).status).toBe('synced');

    // Warm confirmed projection snapshot on Device A up to seq 8.
    const warmLoaded = await engineA.loadGroupState(groupId);
    expect(warmLoaded?.state.entries).toHaveLength(5);
    expect((await storageA.getProjection(groupId))?.projectedSeq).toBe(8);

    // Device B opens the group and pushes 2 remote events (seq 9: rename, seq 10: expense).
    expect((await engineB.openGroupFromSecret(created.keys.secret)).status).toBe('opened');
    await engineB.enqueueGroupEvents(
      groupId,
      [
        { type: 'group.meta.update', data: { name: 'Remote Renamed Trip' } },
        {
          type: 'entry.upsert',
          data: {
            entryId: crypto.randomUUID(),
            kind: 'expense',
            description: 'Remote Taxi',
            date: '2026-08-11',
            amount: 2400,
            payers: [{ participantId: sam.participantId, amount: 2400 }],
            split: {
              mode: 'equal',
              participants: [
                { participantId: alex.participantId },
                { participantId: sam.participantId },
              ],
            },
            updatedAt: '2026-08-11T09:00:00Z',
          },
        },
      ],
      0,
    );
    expect((await engineB.syncGroup(groupId)).status).toBe('synced');

    const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt');

    // Sync on Device A decrypts only the 2 pulled events and updates cachedName without full reload.
    const syncOutcome = await engineA.syncGroup(groupId);
    expect(syncOutcome).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 2,
      pushedCount: 0,
      lastSyncedSeq: 10,
    });
    expect(decryptSpy).toHaveBeenCalledTimes(2);
    expect((await storageA.getGroup(groupId))?.cachedName).toBe('Remote Renamed Trip');

    // Incremental loadGroupState decrypts only delta seq 9..10 (not seq 1..8).
    decryptSpy.mockClear();
    const afterDelta = await engineA.loadGroupState(groupId);
    expect(decryptSpy).toHaveBeenCalledTimes(2);
    expect(afterDelta?.state.name).toBe('Remote Renamed Trip');
    expect(afterDelta?.state.entries).toHaveLength(6);
    expect((await storageA.getProjection(groupId))?.projectedSeq).toBe(10);

    // Cold restart (fresh SyncEngine instance) uses IndexedDB snapshot with 0 decrypts.
    decryptSpy.mockClear();
    const coldEngineA = new SyncEngine({
      storage: storageA,
      api: new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' }),
    });
    const coldLoaded = await coldEngineA.loadGroupState(groupId);
    expect(decryptSpy).toHaveBeenCalledTimes(0);
    expect(coldLoaded?.state.name).toBe('Remote Renamed Trip');
    expect(coldLoaded?.state.entries).toHaveLength(6);

    // Parity check against a full decrypt + projectGroupState over all confirmed events.
    const allStored = await storageA.listConfirmedEvents(groupId);
    const allDecrypted: ConfirmedDomainEvent[] = await Promise.all(
      allStored.map(async (ev) => ({
        seq: ev.seq,
        eventId: ev.eventId,
        payload: await decryptEvent(created.keys, ev),
      })),
    );
    const fullState = projectGroupState(allDecrypted, []);
    expect(coldLoaded?.state.entries).toEqual(fullState.entries);
    expect(coldLoaded?.state.balances).toEqual(fullState.balances);
    expect(coldLoaded?.state.settlements).toEqual(fullState.settlements);
    expect(coldLoaded?.state.totalExpenses).toBe(fullState.totalExpenses);
  });

  it('keeps outbox out of projections, advances across unsupported_version gaps, and self-heals invalid snapshots', async () => {
    const created = await engineA.createLocalGroup({
      name: 'Self-Heal Group',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });
    const groupId = created.group.groupId;
    const [alex, sam] = created.state.activeParticipants;
    if (!alex || !sam) return;

    await engineA.syncGroup(groupId);
    await engineA.loadGroupState(groupId);

    const snapshotBeforeOutbox = await storageA.getProjection(groupId);
    expect(snapshotBeforeOutbox?.projectedSeq).toBe(3);

    // Local outbox write must show up in state but never be persisted into projections.
    await engineA.enqueueGroupEvent(
      groupId,
      {
        type: 'entry.upsert',
        data: {
          entryId: crypto.randomUUID(),
          kind: 'expense',
          description: 'Offline Lunch',
          date: '2026-08-12',
          amount: 1800,
          payers: [{ participantId: alex.participantId, amount: 1800 }],
          split: {
            mode: 'equal',
            participants: [
              { participantId: alex.participantId },
              { participantId: sam.participantId },
            ],
          },
          updatedAt: '2026-08-12T12:00:00Z',
        },
      },
      0,
    );
    const loadedWithOutbox = await engineA.loadGroupState(groupId);
    expect(loadedWithOutbox?.pendingCount).toBe(1);
    expect(loadedWithOutbox?.state.entries).toHaveLength(1);
    expect(await storageA.getProjection(groupId)).toEqual(snapshotBeforeOutbox);

    // A future protocol version envelope (v=2) advances projectedSeq silently without warning.
    server.groups.get(groupId)?.events.push({
      seq: 4,
      seqMark: mockSeqMark(4),
      eventId: crypto.randomUUID(),
      v: 2,
      iv: 'AAAAAAAAAAAAAAAA',
      payload: 'AAAAAAAAAAAAAAAAAAAAAA',
    });
    const syncWithV2 = await engineA.syncGroup(groupId);
    expect(syncWithV2.status).toBe('synced');
    if (syncWithV2.status === 'synced') {
      expect(syncWithV2.skippedCorruptCount).toBeUndefined();
      // seq 4 (v2) + seq 5 (pushed offline lunch)
      expect(syncWithV2.lastSyncedSeq).toBe(5);
    }
    const afterV2 = await engineA.loadGroupState(groupId);
    expect(afterV2?.skippedCorruptCount).toBe(0);
    expect(afterV2?.state.entries).toHaveLength(1);
    const healthySnapshot = await storageA.getProjection(groupId);
    expect(healthySnapshot?.projectedSeq).toBe(5);

    const makeColdEngine = () =>
      new SyncEngine({
        storage: storageA,
        api: new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' }),
      });

    // 1) projectionVersion mismatch triggers transparent rebuild from `events`.
    await storageA.putProjection({
      ...healthySnapshot!,
      projectionVersion: PROJECTION_VERSION + 1,
      name: 'Corrupted Old Version',
    });
    const rebuiltVersion = await makeColdEngine().loadGroupState(groupId);
    expect(rebuiltVersion?.state.name).toBe('Self-Heal Group');
    expect(rebuiltVersion?.state.entries).toHaveLength(1);
    expect((await storageA.getProjection(groupId))?.projectionVersion).toBe(PROJECTION_VERSION);
    expect((await storageA.getProjection(groupId))?.name).toBe('Self-Heal Group');

    // 2) Inconsistent projectedSeq > lastSyncedSeq triggers full rebuild from `events`.
    await storageA.putProjection({
      ...healthySnapshot!,
      projectedSeq: 999,
      name: 'Impossible Future Seq',
    });
    const rebuiltInconsistent = await makeColdEngine().loadGroupState(groupId);
    expect(rebuiltInconsistent?.state.name).toBe('Self-Heal Group');
    expect((await storageA.getProjection(groupId))?.projectedSeq).toBe(5);

    // 3) Missing snapshot is transparently rebuilt from `events`.
    await storageA.deleteProjection(groupId);
    const rebuiltMissing = await makeColdEngine().loadGroupState(groupId);
    expect(rebuiltMissing?.state.name).toBe('Self-Heal Group');
    expect((await storageA.getProjection(groupId))?.projectedSeq).toBe(5);
  });
});
