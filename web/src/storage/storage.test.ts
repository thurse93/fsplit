import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveGroupKeys, generateGroupSecret } from '../crypto';
import {
  buildLinksExport,
  FsplitStorage,
  importLinksIntoStorage,
  openFsplitStorage,
  parseAndValidateLinksImport,
  StorageError,
  StaleSyncError,
  type GroupRecord,
  StoredGroupProjection,
} from './index';
import { PROJECTION_VERSION } from '../domain';

let dbCounter = 0;

function nextDbName(): string {
  dbCounter += 1;
  return `fsplit_test_storage_${Date.now()}_${dbCounter}`;
}

function makeEnvelope(eventId: string) {
  return {
    eventId,
    v: 1,
    iv: 'AAAAAAAAAAAAAAAA',
    payload: 'BBBBBBBBBBBBBBBBBBBBBBBB',
    seqMark: 'AAAAAAAAAAAAAAAAAAAAAA',
  };
}

describe('FsplitStorage', () => {
  let storage: FsplitStorage;
  let storageName: string;

  beforeEach(async () => {
    storageName = nextDbName();
    storage = await openFsplitStorage(storageName);
  });

  afterEach(() => {
    storage.close();
    vi.unstubAllGlobals();
  });

  it('cleans abandoned and legacy stages on restart without touching concurrent builds', async () => {
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = storage.withHistoryStage('active-first', 'group-a', async () => {
      await storage.stageConfirmedEvents('active-first', 'group-a', [
        { groupId: 'group-a', seq: 1, ...makeEnvelope('active-event') },
      ]);
      signalFirst();
      await firstGate;
      await storage.stageConfirmedEvents('active-first', 'group-a', [
        { groupId: 'group-a', seq: 2, ...makeEnvelope('second-event') },
      ]);
    });
    await firstStarted;

    const raw = await openDB(storageName);
    try {
      await storage.beginStaging('orphan', 'group-a');
      await storage.stageConfirmedEvents('orphan', 'group-a', [
        { groupId: 'group-a', seq: 1, ...makeEnvelope('orphan-event') },
      ]);
      await raw.add('stagedEvents', {
        stageId: 'legacy-orphan',
        groupId: 'group-b',
        seq: 1,
        ...makeEnvelope('legacy-event'),
      });

      const restarted = await openFsplitStorage(storageName);
      try {
        expect((await raw.getAll('stagedEvents')).map((record) => record.stageId)).toEqual([
          'active-first',
          'active-first',
        ]);
        let releaseSecond!: () => void;
        let signalSecond!: () => void;
        const secondStarted = new Promise<void>((resolve) => {
          signalSecond = resolve;
        });
        const secondGate = new Promise<void>((resolve) => {
          releaseSecond = resolve;
        });
        const second = restarted.withHistoryStage('active-second', 'group-b', async () => {
          await restarted.stageConfirmedEvents('active-second', 'group-b', [
            { groupId: 'group-b', seq: 1, ...makeEnvelope('other-active-event') },
          ]);
          signalSecond();
          await secondGate;
        });
        try {
          await secondStarted;
          releaseFirst();
          await first;
          expect((await raw.getAll('stagedEvents')).map((record) => record.stageId)).toEqual([
            'active-second',
            'active-second',
          ]);
        } finally {
          releaseSecond();
          await second;
        }
        expect(await raw.getAll('stagedEvents')).toEqual([]);
      } finally {
        restarted.close();
      }
    } finally {
      releaseFirst();
      await first;
      raw.close();
    }
  });

  it('cleans every failed attempt and refuses unsafe staging without Web Locks', async () => {
    const raw = await openDB(storageName);
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(
          storage.withHistoryStage(`failure-${attempt}`, 'group-a', async () => {
            await storage.stageConfirmedEvents(`failure-${attempt}`, 'group-a', [
              { groupId: 'group-a', seq: 1, ...makeEnvelope('event') },
            ]);
            throw new Error('Interrupted download');
          }),
        ).rejects.toThrow('Interrupted download');
      }
      expect(await raw.getAll('stagedEvents')).toEqual([]);
      await storage.beginStaging('orphan', 'group-a');
      vi.stubGlobal('navigator', {});
      await expect(
        storage.withHistoryStage('unsupported', 'group-a', async () => {}),
      ).rejects.toMatchObject({
        code: 'staging_unsupported',
      });
      await expect(storage.discardAbandonedStages()).rejects.toMatchObject({
        code: 'staging_unsupported',
      });
      expect((await raw.getAll('stagedEvents')).map((record) => record.stageId)).toEqual([
        'orphan',
      ]);
    } finally {
      raw.close();
    }
  });

  it('cleans a stage once a closing tab releases its lock after startup', async () => {
    let release!: () => void;
    let signalHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      signalHeld = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const owner = navigator.locks.request(
      `fsplit:stage:${JSON.stringify([storageName, 'closing-tab'])}`,
      async () => {
        await storage.beginStaging('closing-tab', 'group-a');
        await storage.stageConfirmedEvents('closing-tab', 'group-a', [
          { groupId: 'group-a', seq: 1, ...makeEnvelope('event') },
        ]);
        signalHeld();
        await gate;
      },
    );
    await held;
    const raw = await openDB(storageName);
    const restarted = await openFsplitStorage(storageName);
    try {
      expect(await raw.getAll('stagedEvents')).toHaveLength(2);
      release();
      await owner;
      await vi.waitFor(async () => {
        expect(await raw.getAll('stagedEvents')).toEqual([]);
      });
    } finally {
      release();
      await owner;
      restarted.close();
      raw.close();
    }
  });

  it('invalidates an active stage on deletion even if the group is reimported', async () => {
    const group: GroupRecord = {
      groupId: 'group-a',
      secret: 'A'.repeat(43),
      status: 'active',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: 'Imported',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1,
    };
    const raw = await openDB(storageName);
    try {
      await storage.putGroup(group);
      await storage.withHistoryStage('active-stage', group.groupId, async () => {
        await storage.stageConfirmedEvents('active-stage', group.groupId, [
          { groupId: group.groupId, seq: 1, ...makeEnvelope('event') },
        ]);
        await storage.beginStaging('abandoned-stage', group.groupId);
        await storage.deleteGroup(group.groupId);
        expect((await raw.getAll('stagedEvents')).map((record) => record.stageId)).toEqual([
          'active-stage',
          'active-stage',
        ]);
        await storage.putGroup(group);
        await expect(
          storage.saveOpenedRemoteGroup(
            { ...group, lastSyncedSeq: 1 },
            'active-stage',
            undefined,
            0,
          ),
        ).rejects.toBeInstanceOf(StaleSyncError);
        await expect(
          storage.stageConfirmedEvents('active-stage', group.groupId, [
            { groupId: group.groupId, seq: 2, ...makeEnvelope('late-event') },
          ]),
        ).rejects.toBeInstanceOf(StaleSyncError);
      });
      expect(await storage.getGroup(group.groupId)).toEqual(group);
      expect(await storage.listConfirmedEvents(group.groupId)).toEqual([]);
      expect(await raw.getAll('stagedEvents')).toEqual([]);
    } finally {
      raw.close();
    }
  });

  it('creates local_pending group atomically with outbox events and lists summaries sorted by lastOpenedAt', async () => {
    const secretA = generateGroupSecret();
    const secretB = generateGroupSecret();
    const keysA = await deriveGroupKeys(secretA);
    const keysB = await deriveGroupKeys(secretB);

    const groupA: GroupRecord = {
      groupId: keysA.groupId,
      secret: secretA,
      status: 'local_pending',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: 'Trip A',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1000,
    };
    const groupB: GroupRecord = {
      groupId: keysB.groupId,
      secret: secretB,
      status: 'active',
      lastSyncedSeq: 3,
      lastActivityAt: null,
      cachedName: 'Trip B',
      cachedCurrency: 'USD',
      lastOpenedAt: 2000,
    };

    const outboxA = await storage.createLocalGroup(groupA, [
      makeEnvelope('00000000-0000-4000-8000-000000000001'),
      makeEnvelope('00000000-0000-4000-8000-000000000002'),
    ]);
    await storage.putGroup(groupB);

    expect(outboxA.map((e) => e.localOrder)).toEqual([1, 2]);

    const summaries = await storage.listGroupSummaries();
    expect(summaries.map((g) => g.groupId)).toEqual([keysB.groupId, keysA.groupId]);
    expect(summaries[0]?.pendingCount).toBe(0);
    expect(summaries[1]?.pendingCount).toBe(2);
  });

  it('updates and clears local selfParticipantId via GroupMetadataPatch', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);

    await storage.putGroup({
      groupId: keys.groupId,
      secret,
      status: 'active',
      lastSyncedSeq: 1,
      lastActivityAt: null,
      cachedName: 'Shared Trip',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1000,
    });

    const assigned = await storage.updateGroup(keys.groupId, {
      selfParticipantId: '00000000-0000-4000-8000-0000000000aa',
    });
    expect(assigned?.selfParticipantId).toBe('00000000-0000-4000-8000-0000000000aa');

    // Unrelated patches must preserve selfParticipantId.
    const preserved = await storage.updateGroup(keys.groupId, { cachedName: 'Renamed Trip' });
    expect(preserved?.selfParticipantId).toBe('00000000-0000-4000-8000-0000000000aa');

    // Explicit null clears selfParticipantId (e.g. when deleting own unreferenced participant).
    const cleared = await storage.updateGroup(keys.groupId, { selfParticipantId: null });
    expect(cleared?.selfParticipantId).toBeUndefined();
    expect((await storage.getGroup(keys.groupId))?.selfParticipantId).toBeUndefined();
  });

  it('assigns strictly monotonic localOrder and rejects writes to expired groups', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);

    await storage.createLocalGroup(
      {
        groupId: keys.groupId,
        secret,
        status: 'local_pending',
        lastSyncedSeq: 0,
        lastActivityAt: null,
        cachedName: 'Weekend',
        cachedCurrency: 'EUR',
        lastOpenedAt: 1000,
      },
      [makeEnvelope('00000000-0000-4000-8000-000000000001')],
    );

    const added = await storage.enqueueOutboxEvents(
      keys.groupId,
      [
        makeEnvelope('00000000-0000-4000-8000-000000000002'),
        makeEnvelope('00000000-0000-4000-8000-000000000003'),
      ],
      0,
      { cachedName: 'Weekend Renamed' },
    );
    expect(added.map((e) => e.localOrder)).toEqual([2, 3]);
    expect((await storage.getGroup(keys.groupId))?.cachedName).toBe('Weekend Renamed');

    await storage.updateGroup(keys.groupId, { status: 'expired' });
    await expect(
      storage.enqueueOutboxEvents(
        keys.groupId,
        [makeEnvelope('00000000-0000-4000-8000-000000000004')],
        0,
      ),
    ).rejects.toMatchObject<Partial<StorageError>>({ code: 'group_expired' });
  });

  it('advances lastSyncedSeq only across contiguous confirmed sequences on commitPushedEvents', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);

    await storage.putGroup({
      groupId: keys.groupId,
      secret,
      status: 'active',
      lastSyncedSeq: 2,
      lastActivityAt: null,
      cachedName: 'Dinner',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1000,
    });

    const outbox = await storage.enqueueOutboxEvents(
      keys.groupId,
      [makeEnvelope('00000000-0000-4000-8000-000000000010')],
      0,
    );

    // Simulate concurrent remote writes occupying seq 3 and 4, so our event receives seq 5.
    const commitRes = await storage.commitPushedEvents(
      keys.groupId,
      outbox,
      [
        {
          eventId: '00000000-0000-4000-8000-000000000010',
          seq: 5,
          seqMark: 'AAAAAAAAAAAAAAAAAAAAAA',
        },
      ],
      2_000,
    );
    expect((await storage.getGroup(keys.groupId))?.lastActivityAt).toBe(2_000);

    // A late write carrying an older observation must not rewind server activity.
    await storage.applyPulledEvents(keys.groupId, [], 2, 1_000);
    expect((await storage.getGroup(keys.groupId))?.lastActivityAt).toBe(2_000);

    expect(commitRes.committedCount).toBe(1);
    // Must stay at 2 so the subsequent post-pull fetches seq 3 and 4.
    expect(commitRes.lastSyncedSeq).toBe(2);
    expect(await storage.countOutboxEvents(keys.groupId)).toBe(0);
    expect((await storage.listConfirmedEvents(keys.groupId)).map((e) => e.seq)).toEqual([5]);
  });

  it('deletes group together with confirmed and outbox events atomically and stores appState', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);

    await storage.createLocalGroup(
      {
        groupId: keys.groupId,
        secret,
        status: 'active',
        lastSyncedSeq: 1,
        lastActivityAt: null,
        cachedName: 'Delete Me',
        cachedCurrency: 'EUR',
        lastOpenedAt: 1000,
      },
      [makeEnvelope('00000000-0000-4000-8000-000000000002')],
    );
    await storage.applyPulledEvents(
      keys.groupId,
      [{ groupId: keys.groupId, seq: 1, ...makeEnvelope('00000000-0000-4000-8000-000000000001') }],
      1,
      1_000,
    );

    await storage.putProjection({
      groupId: keys.groupId,
      projectionVersion: PROJECTION_VERSION,
      projectedSeq: 1,
      nextOrderIndex: 1,
      initialized: true,
      name: 'Delete Me',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      createdAt: '2026-08-01T00:00:00Z',
      participants: [],
      entries: [],
    });

    await storage.deleteGroup(keys.groupId);
    expect(await storage.getGroup(keys.groupId)).toBeUndefined();
    expect(await storage.listConfirmedEvents(keys.groupId)).toEqual([]);
    expect(await storage.listOutboxEvents(keys.groupId)).toEqual([]);
    expect(await storage.getProjection(keys.groupId)).toBeUndefined();

    await storage.setAppState('locale', 'de');
    expect(await storage.getAppState('locale')).toBe('de');
    await storage.deleteAppState('locale');
    expect(await storage.getAppState('locale')).toBeUndefined();
  });

  it('advances lastSyncedSeq on applyPulledEvents even when skipped corrupt events leave gaps or empty batches', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);

    await storage.putGroup({
      groupId: keys.groupId,
      secret,
      status: 'active',
      lastSyncedSeq: 2,
      lastActivityAt: null,
      cachedName: 'Gap Test',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1000,
    });

    // Empty batch (e.g. seq 3 was corrupt and skipped) still advances lastSyncedSeq.
    const emptyAdded = await storage.applyPulledEvents(keys.groupId, [], 3, 1_000);
    expect(emptyAdded).toBe(0);
    expect((await storage.getGroup(keys.groupId))?.lastSyncedSeq).toBe(3);
    expect(await storage.listConfirmedEvents(keys.groupId)).toEqual([]);

    // Batch with a gap (seq 4 skipped, seq 5 valid) stores only seq 5 and advances to 5.
    const gappedAdded = await storage.applyPulledEvents(
      keys.groupId,
      [{ groupId: keys.groupId, seq: 5, ...makeEnvelope('00000000-0000-4000-8000-000000000005') }],
      5,
      1_000,
    );
    expect(gappedAdded).toBe(1);
    expect((await storage.getGroup(keys.groupId))?.lastSyncedSeq).toBe(5);
    expect((await storage.listConfirmedEvents(keys.groupId)).map((ev) => ev.seq)).toEqual([5]);
  });

  it('rejects a conflicting overlapping event even when the highest known position is unchanged', async () => {
    const groupId = 'overlapping-history';
    const original = { groupId, seq: 4, ...makeEnvelope('original') };
    await storage.putGroup({
      groupId,
      secret: 'secret',
      status: 'active',
      lastSyncedSeq: 3,
      knownSeq: 5,
      knownSeqMark: 'highest-marker',
      lastActivityAt: null,
      cachedName: 'Trip',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1_000,
    });
    await storage.applyPulledEvents(groupId, [original], 3, 1_000);
    await storage.enqueueOutboxEvents(groupId, [makeEnvelope('pending')], 0);
    const groupBefore = await storage.getGroup(groupId);

    await expect(
      storage.applyPulledEvents(
        groupId,
        [{ ...original, eventId: 'old-history', seqMark: 'different-marker' }],
        4,
        2_000,
        0,
        false,
        { seq: 5, seqMark: 'highest-marker' },
      ),
    ).rejects.toBeInstanceOf(StaleSyncError);
    expect(await storage.getGroup(groupId)).toEqual(groupBefore);
    expect(await storage.listConfirmedEvents(groupId)).toEqual([original]);
    expect(await storage.countOutboxEvents(groupId)).toBe(1);
  });

  it('saveOpenedRemoteGroup preserves existing selfParticipantId', async () => {
    const groupId = 'group-multi-tab-1';
    const secret = 'A'.repeat(43);

    await storage.putGroup({
      groupId,
      secret,
      status: 'active',
      lastSyncedSeq: 2,
      lastActivityAt: null,
      cachedName: 'Trip',
      cachedCurrency: 'EUR',
      lastOpenedAt: 2_000,
      selfParticipantId: 'participant-alice',
    });

    await storage.beginStaging('stage-existing-group', groupId);
    const saved = await storage.saveOpenedRemoteGroup(
      {
        groupId,
        secret,
        status: 'active',
        lastSyncedSeq: 1,
        lastActivityAt: null,
        cachedName: 'Trip',
        cachedCurrency: 'EUR',
        lastOpenedAt: 1_500,
      },
      'stage-existing-group',
    );

    expect(saved.selfParticipantId).toBe('participant-alice');
    expect(saved.lastSyncedSeq).toBe(2);
    expect(saved.lastOpenedAt).toBe(2_000);

    const persisted = await storage.getGroup(groupId);
    expect(persisted?.selfParticipantId).toBe('participant-alice');
    expect(persisted?.lastSyncedSeq).toBe(2);
    expect(persisted?.lastOpenedAt).toBe(2_000);
  });

  it('lists confirmed delta events strictly after afterSeq without leaking other groups', async () => {
    const groupA = 'group-alpha-0000000001';
    const groupB = 'group-beta-00000000002';

    const stagedGroupA = 'stage-group-alpha';
    const groupAEvents = [
      { groupId: groupA, seq: 1, ...makeEnvelope('00000000-0000-4000-8000-000000000001') },
      { groupId: groupA, seq: 2, ...makeEnvelope('00000000-0000-4000-8000-000000000002') },
      // Intentional gap at seq 3
      { groupId: groupA, seq: 4, ...makeEnvelope('00000000-0000-4000-8000-000000000004') },
      { groupId: groupA, seq: 5, ...makeEnvelope('00000000-0000-4000-8000-000000000005') },
    ];
    await storage.beginStaging(stagedGroupA, groupA);
    await storage.stageConfirmedEvents(stagedGroupA, groupA, groupAEvents);
    await storage.saveOpenedRemoteGroup(
      {
        groupId: groupA,
        secret: 'A'.repeat(43),
        status: 'active',
        lastSyncedSeq: 5,
        lastActivityAt: null,
        cachedName: 'Group A',
        cachedCurrency: 'EUR',
        lastOpenedAt: 1000,
      },
      stagedGroupA,
    );
    const stagedGroupB = 'stage-group-beta';
    const groupBEvents = [
      { groupId: groupB, seq: 1, ...makeEnvelope('00000000-0000-4000-8000-000000000101') },
      { groupId: groupB, seq: 2, ...makeEnvelope('00000000-0000-4000-8000-000000000102') },
    ];
    await storage.beginStaging(stagedGroupB, groupB);
    await storage.stageConfirmedEvents(stagedGroupB, groupB, groupBEvents);
    await storage.saveOpenedRemoteGroup(
      {
        groupId: groupB,
        secret: 'B'.repeat(43),
        status: 'active',
        lastSyncedSeq: 2,
        lastActivityAt: null,
        cachedName: 'Group B',
        cachedCurrency: 'USD',
        lastOpenedAt: 1000,
      },
      stagedGroupB,
    );

    expect((await storage.listConfirmedEventsAfter(groupA, 0)).map((e) => e.seq)).toEqual([
      1, 2, 4, 5,
    ]);
    expect((await storage.listConfirmedEventsAfter(groupA, 2)).map((e) => e.seq)).toEqual([4, 5]);
    expect((await storage.listConfirmedEventsAfter(groupA, 4)).map((e) => e.seq)).toEqual([5]);
    expect(await storage.listConfirmedEventsAfter(groupA, 5)).toEqual([]);
    expect(await storage.listConfirmedEventsAfter(groupA, Number.MAX_SAFE_INTEGER)).toEqual([]);
  });

  it('persists initial projection in saveOpenedRemoteGroup without stale overwrites or outbox leaks', async () => {
    const groupId = 'group-proj-00000000001';
    const makeProjection = (projectedSeq: number): StoredGroupProjection => ({
      groupId,
      projectionVersion: PROJECTION_VERSION,
      projectedSeq,
      nextOrderIndex: projectedSeq,
      initialized: true,
      name: `Trip @${projectedSeq}`,
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      createdAt: '2026-08-01T00:00:00Z',
      participants: [],
      entries: [],
    });

    const firstStageId = 'stage-projection-first';
    const firstEvents = [
      { groupId, seq: 1, ...makeEnvelope('00000000-0000-4000-8000-000000000001') },
      { groupId, seq: 4, ...makeEnvelope('00000000-0000-4000-8000-000000000004') },
    ];
    await storage.beginStaging(firstStageId, groupId);
    await storage.stageConfirmedEvents(firstStageId, groupId, firstEvents);
    await storage.saveOpenedRemoteGroup(
      {
        groupId,
        secret: 'A'.repeat(43),
        status: 'active',
        lastSyncedSeq: 4,
        lastActivityAt: null,
        cachedName: 'Trip @4',
        cachedCurrency: 'EUR',
        lastOpenedAt: 2000,
      },
      firstStageId,
      makeProjection(4),
    );

    const saved = await storage.getProjection(groupId);
    expect(saved?.projectedSeq).toBe(4);
    expect(saved?.name).toBe('Trip @4');

    // A stale concurrent saveOpenedRemoteGroup must not overwrite a newer projection.
    await storage.beginStaging('stage-projection-stale', groupId);
    await storage.saveOpenedRemoteGroup(
      {
        groupId,
        secret: 'A'.repeat(43),
        status: 'active',
        lastSyncedSeq: 2,
        lastActivityAt: null,
        cachedName: 'Trip @2',
        cachedCurrency: 'EUR',
        lastOpenedAt: 1500,
      },
      'stage-projection-stale',
      makeProjection(2),
    );
    expect((await storage.getProjection(groupId))?.projectedSeq).toBe(4);

    // Enqueueing local outbox events must never modify the confirmed projection snapshot.
    await storage.enqueueOutboxEvents(
      groupId,
      [makeEnvelope('00000000-0000-4000-8000-000000000099')],
      0,
    );
    expect(await storage.getProjection(groupId)).toEqual(saved);
  });

  it('atomically marks the group expired, clears its outbox, and keeps confirmed events and other groups intact', async () => {
    const storage = await openFsplitStorage(`test-expire-clear-${crypto.randomUUID()}`);
    try {
      await storage.createLocalGroup(
        {
          groupId: 'group-a',
          secret: 'A'.repeat(43),
          status: 'active',
          lastSyncedSeq: 2,
          lastActivityAt: null,
          cachedName: 'Trip A',
          cachedCurrency: 'EUR',
          lastOpenedAt: 1000,
        },
        [
          { eventId: 'ev-a-out-1', v: 1, iv: 'iv1', payload: 'p1' },
          { eventId: 'ev-a-out-2', v: 1, iv: 'iv2', payload: 'p2' },
        ],
      );
      await storage.applyPulledEvents(
        'group-a',
        [
          {
            groupId: 'group-a',
            seq: 1,
            seqMark: 'AAAAAAAAAAAAAAAAAAAAAA',
            eventId: 'ev-a-1',
            v: 1,
            iv: 'iv0',
            payload: 'p0',
          },
        ],
        1,
        1_000,
      );

      await storage.createLocalGroup(
        {
          groupId: 'group-b',
          secret: 'B'.repeat(43),
          status: 'active',
          lastSyncedSeq: 1,
          lastActivityAt: null,
          cachedName: 'Trip B',
          cachedCurrency: 'USD',
          lastOpenedAt: 2000,
        },
        [{ eventId: 'ev-b-out-1', v: 1, iv: 'ivb', payload: 'pb' }],
      );

      const updated = await storage.markGroupExpiredAndClearOutbox('group-a');
      expect(updated?.status).toBe('expired');

      const reloadedA = await storage.getGroup('group-a');
      expect(reloadedA?.status).toBe('expired');
      expect(await storage.listOutboxEvents('group-a')).toEqual([]);
      expect(await storage.countOutboxEvents('group-a')).toBe(0);
      expect(await storage.listConfirmedEvents('group-a')).toHaveLength(1);

      // Other group remains completely untouched.
      expect((await storage.getGroup('group-b'))?.status).toBe('active');
      expect(await storage.countOutboxEvents('group-b')).toBe(1);

      // Subsequent local writes are rejected because the group is expired.
      await expect(
        storage.enqueueOutboxEvents(
          'group-a',
          [{ eventId: 'ev-a-out-3', v: 1, iv: 'iv3', payload: 'p3' }],
          1,
        ),
      ).rejects.toMatchObject({ code: 'group_expired' });
    } finally {
      storage.close();
    }
  });

  it('invalidates stale sync commits during rebuild even when localOrder is reused', async () => {
    const secret = generateGroupSecret();
    const keys = await deriveGroupKeys(secret);
    const group: GroupRecord = {
      groupId: keys.groupId,
      secret,
      status: 'active',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: 'Before rebuild',
      cachedCurrency: 'EUR',
      lastOpenedAt: 1_000,
    };
    const oldOutbox = await storage.createLocalGroup(group, [makeEnvelope('old-event')]);

    const rebuild = await storage.beginHistoryRebuild(keys.groupId, 0);
    expect(rebuild).toEqual({ generation: 1, discardedOutboxCount: 1 });
    expect(await storage.listConfirmedEvents(keys.groupId)).toEqual([]);
    expect(await storage.listOutboxEvents(keys.groupId)).toEqual([]);

    const rebuiltEvent = {
      groupId: keys.groupId,
      seq: 1,
      ...makeEnvelope('server-event'),
      seqMark: 'AAAAAAAAAAAAAAAAAAAAAA',
    };
    const projection: StoredGroupProjection = {
      groupId: keys.groupId,
      projectionVersion: PROJECTION_VERSION,
      projectedSeq: 1,
      nextOrderIndex: 0,
      initialized: true,
      name: 'After rebuild',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      createdAt: '2026-08-01T00:00:00Z',
      participants: [],
      entries: [],
    };
    const rebuildStageId = 'stage-rebuild-test';
    await storage.beginStaging(rebuildStageId, keys.groupId);
    await storage.stageConfirmedEvents(rebuildStageId, keys.groupId, [rebuiltEvent]);
    await storage.completeHistoryRebuild(keys.groupId, rebuild!.generation, {
      stageId: rebuildStageId,
      lastSyncedSeq: 1,
      lastSeqMark: rebuiltEvent.seqMark,
      lastActivityAt: 500,
      serverLimitReached: false,
      cachedName: 'After rebuild',
      cachedCurrency: 'EUR',
      projection,
      selfParticipantId: null,
    });

    const newOutbox = await storage.enqueueOutboxEvents(
      keys.groupId,
      [makeEnvelope('new-event')],
      1,
    );
    expect(newOutbox[0]?.localOrder).toBe(oldOutbox[0]?.localOrder);
    await expect(
      storage.commitPushedEvents(
        keys.groupId,
        oldOutbox,
        [{ eventId: 'old-event', seq: 2, seqMark: 'AAAAAAAAAAAAAAAAAAAAAA' }],
        600,
        undefined,
        0,
      ),
    ).rejects.toBeInstanceOf(StaleSyncError);

    expect(await storage.listOutboxEvents(keys.groupId)).toEqual(newOutbox);
    expect((await storage.listConfirmedEvents(keys.groupId)).map((event) => event.seq)).toEqual([
      1,
    ]);
    expect((await storage.getGroup(keys.groupId))?.lastActivityAt).toBe(500);
  });

  it('returns undefined when the group does not exist', async () => {
    const storage = await openFsplitStorage(`test-expire-missing-${crypto.randomUUID()}`);
    try {
      await expect(storage.markGroupExpiredAndClearOutbox('missing')).resolves.toBeUndefined();
    } finally {
      storage.close();
    }
  });
});

describe('Link Export / Import', () => {
  let storage: FsplitStorage;

  beforeEach(async () => {
    storage = await openFsplitStorage(nextDbName());
  });

  afterEach(() => {
    storage.close();
  });

  it('imports groups in one transaction and skips existing groups and duplicates', async () => {
    const secret1 = generateGroupSecret();
    const secret2 = generateGroupSecret();
    const keys1 = await deriveGroupKeys(secret1);
    const keys2 = await deriveGroupKeys(secret2);

    await storage.putGroup({
      groupId: keys1.groupId,
      secret: secret1,
      status: 'active',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: 'Existing',
      cachedCurrency: '',
      lastOpenedAt: 100,
    });

    const payload = buildLinksExport(
      [
        {
          groupId: keys1.groupId,
          secret: secret1,
          status: 'active',
          lastSyncedSeq: 0,
          lastActivityAt: null,
          cachedName: 'Existing',
          cachedCurrency: '',
          lastOpenedAt: 100,
        },
        {
          groupId: keys2.groupId,
          secret: secret2,
          status: 'active',
          lastSyncedSeq: 0,
          lastActivityAt: null,
          cachedName: 'New',
          cachedCurrency: '',
          lastOpenedAt: 100,
        },
        {
          groupId: keys2.groupId,
          secret: secret2,
          status: 'active',
          lastSyncedSeq: 0,
          lastActivityAt: null,
          cachedName: 'New',
          cachedCurrency: '',
          lastOpenedAt: 100,
        },
      ],
      'https://split.example.org',
      '2026-08-10T12:00:00Z',
    );

    const result = await importLinksIntoStorage(
      storage,
      JSON.stringify(payload),
      'https://split.example.org',
      9000,
    );

    expect(result).toEqual({
      ok: true,
      importedGroupIds: [keys2.groupId],
      importedCount: 1,
      skippedCount: 2,
    });
  });

  it('returns a storage error instead of reporting success when the import transaction fails', async () => {
    const secret = generateGroupSecret();
    const payload = buildLinksExport(
      [
        {
          groupId: 'unused',
          secret,
          status: 'active',
          lastSyncedSeq: 0,
          lastActivityAt: null,
          cachedName: 'New',
          cachedCurrency: '',
          lastOpenedAt: 100,
        },
      ],
      'https://split.example.org',
      '2026-08-10T12:00:00Z',
    );

    vi.spyOn(storage, 'importGroups').mockRejectedValue(new Error('quota exceeded'));

    const result = await importLinksIntoStorage(
      storage,
      JSON.stringify(payload),
      'https://split.example.org',
      9000,
    );

    expect(result).toMatchObject({
      ok: false,
      code: 'storage_error',
    });
  });

  it('round-trips export and import including optional selfParticipantId while skipping already stored groups', async () => {
    const secret1 = generateGroupSecret();
    const secret2 = generateGroupSecret();
    const secret3 = generateGroupSecret();
    const keys1 = await deriveGroupKeys(secret1);
    const keys2 = await deriveGroupKeys(secret2);
    const keys3 = await deriveGroupKeys(secret3);

    const payload = buildLinksExport(
      [
        {
          groupId: keys1.groupId,
          secret: secret1,
          status: 'active',
          lastSyncedSeq: 2,
          lastActivityAt: null,
          cachedName: 'Italy 2026',
          cachedCurrency: 'EUR',
          lastOpenedAt: 3000,
          selfParticipantId: '00000000-0000-4000-8000-000000000099',
        },
        {
          groupId: keys2.groupId,
          secret: secret2,
          status: 'active',
          lastSyncedSeq: 1,
          lastActivityAt: null,
          cachedName: 'Pub Night',
          cachedCurrency: 'EUR',
          lastOpenedAt: 2000,
          selfParticipantId: '  00000000-0000-4000-8000-000000000022  ',
        },
        {
          groupId: keys3.groupId,
          secret: secret3,
          status: 'expired',
          lastSyncedSeq: 4,
          lastActivityAt: null,
          cachedName: 'Old Trip',
          cachedCurrency: 'CHF',
          lastOpenedAt: 1000,
          selfParticipantId: '   ',
        },
      ],
      'https://split.example.org',
      '2026-08-10T12:00:00Z',
    );

    expect(payload.groups).toEqual([
      {
        name: 'Italy 2026',
        v: 1,
        secret: secret1,
        selfParticipantId: '00000000-0000-4000-8000-000000000099',
      },
      {
        name: 'Pub Night',
        v: 1,
        secret: secret2,
        selfParticipantId: '00000000-0000-4000-8000-000000000022',
      },
      {
        name: 'Old Trip',
        v: 1,
        secret: secret3,
      },
    ]);

    // Pre-populate group 1 locally with a different identity; import must skip it untouched.
    await storage.putGroup({
      groupId: keys1.groupId,
      secret: secret1,
      status: 'active',
      lastSyncedSeq: 5,
      lastActivityAt: null,
      cachedName: 'Italy 2026',
      cachedCurrency: 'EUR',
      lastOpenedAt: 5000,
      selfParticipantId: '00000000-0000-4000-8000-000000000011',
    });

    const result = await importLinksIntoStorage(
      storage,
      JSON.stringify(payload),
      'https://split.example.org',
      9000,
    );

    expect(result).toEqual({
      ok: true,
      importedGroupIds: [keys2.groupId, keys3.groupId],
      importedCount: 2,
      skippedCount: 1,
    });

    const stored1 = await storage.getGroup(keys1.groupId);
    expect(stored1?.selfParticipantId).toBe('00000000-0000-4000-8000-000000000011');
    expect(stored1?.lastSyncedSeq).toBe(5);

    const stored2 = await storage.getGroup(keys2.groupId);
    expect(stored2?.cachedName).toBe('Pub Night');
    expect(stored2?.status).toBe('active');
    expect(stored2?.lastSyncedSeq).toBe(0);
    expect(stored2?.selfParticipantId).toBe('00000000-0000-4000-8000-000000000022');

    const stored3 = await storage.getGroup(keys3.groupId);
    expect(stored3?.cachedName).toBe('Old Trip');
    expect(stored3?.status).toBe('active');
    expect(stored3?.lastSyncedSeq).toBe(0);
    expect(stored3?.selfParticipantId).toBeUndefined();
  });

  it('trims valid selfParticipantId during import validation and rejects invalid values', () => {
    const validSecret = generateGroupSecret();
    const makePayload = (selfParticipantId: unknown) =>
      JSON.stringify({
        format: 'fsplit-links',
        version: 1,
        origin: 'https://split.example.org',
        exportedAt: '2026-08-10T12:00:00Z',
        groups: [{ name: 'Trip', v: 1, secret: validSecret, selfParticipantId }],
      });

    const validResult = parseAndValidateLinksImport(
      makePayload('  3f2504e0-4f89-41d3-9a0c-0305e82c3301  '),
      'https://split.example.org',
    );
    expect(validResult.ok).toBe(true);
    if (validResult.ok) {
      expect(validResult.payload.groups[0]?.selfParticipantId).toBe(
        '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      );
    }

    for (const invalidId of ['', '   ', null, 123, 'a'.repeat(129)]) {
      const result = parseAndValidateLinksImport(
        makePayload(invalidId),
        'https://split.example.org',
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('invalid_groups');
      }
    }
  });

  it('rejects origin mismatch, unsupported versions, and corrupt secrets entirely', () => {
    const validSecret = generateGroupSecret();
    const base = {
      format: 'fsplit-links',
      version: 1,
      origin: 'https://other.example.org',
      exportedAt: '2026-08-10T12:00:00Z',
      groups: [{ name: 'Trip', v: 1, secret: validSecret }],
    };

    const mismatch = parseAndValidateLinksImport(JSON.stringify(base), 'https://split.example.org');
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.code).toBe('origin_mismatch');
    }

    const badVersion = parseAndValidateLinksImport(
      JSON.stringify({ ...base, origin: 'https://split.example.org', version: 2 }),
      'https://split.example.org',
    );
    expect(badVersion.ok).toBe(false);
    if (!badVersion.ok) {
      expect(badVersion.code).toBe('unsupported_version');
    }

    const badSecret = parseAndValidateLinksImport(
      JSON.stringify({
        ...base,
        origin: 'https://split.example.org',
        groups: [{ name: 'Trip', v: 1, secret: 'too-short' }],
      }),
      'https://split.example.org',
    );
    expect(badSecret.ok).toBe(false);
    if (!badSecret.ok) {
      expect(badSecret.code).toBe('invalid_groups');
    }

    const badJson = parseAndValidateLinksImport('{not-json', 'https://split.example.org');
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.code).toBe('invalid_json');
    }
  });
});
