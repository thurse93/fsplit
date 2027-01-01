import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { encryptEvent } from '../crypto';
import type { DomainEventPayload } from '../domain';
import { openFsplitStorage, StaleSyncError } from '../storage';
import {
  ApiError,
  FetchApiClient,
  FsplitApiClient,
  SyncEngine,
  type ServerEventEnvelope,
} from './index';
import { MockServer, mockSeqMark } from './syncTestFixtures';

describe('Event limit & expired group lifecycle', () => {
  it.each([
    ['network', new ApiError('network', null, 'network_error', 'Network unavailable.')],
    ['server', new ApiError('http', 503, 'unavailable', 'Server unavailable.')],
    ['not found', new ApiError('http', 404, 'group_not_found', 'Group not found.')],
    ['history conflict', new ApiError('http', 409, 'history_conflict', 'History changed.')],
    ['stale generation', new StaleSyncError()],
    ['unexpected error', new Error('Invalid response.')],
  ] as const)(
    'handles a %s error from the final pull after a rejected batch',
    async (kind, finalPullError) => {
      const storage = await openFsplitStorage(`test-limit-final-pull-${crypto.randomUUID()}`);
      try {
        const server = new MockServer();
        const base = new FetchApiClient({
          fetchFn: server.fetchFn,
          baseUrl: 'https://fsplit.test',
        });
        let pulls = 0;
        const api: FsplitApiClient = {
          createGroup: (groupId, token, events) => base.createGroup(groupId, token, events),
          async listEvents(groupId, token, after, limit, known) {
            pulls += 1;
            if (pulls === 2) throw finalPullError;
            return base.listEvents(groupId, token, after, limit, known);
          },
          appendEvents: (groupId, token, events, known) =>
            base.appendEvents(groupId, token, events, known),
          fetchMeta: () => base.fetchMeta(),
        };
        const engine = new SyncEngine({ storage, api });
        const created = await engine.createLocalGroup({
          name: 'Final pull error',
          currencyCode: 'EUR',
          minorUnitDigits: 2,
          participantNames: ['Alex', 'Sam'],
          selfParticipantIndex: 0,
        });
        await engine.syncGroup(created.group.groupId);
        server.groupMaxEvents = 4;
        const pending = await engine.enqueueGroupEvents(
          created.group.groupId,
          [
            { type: 'group.meta.update', data: { name: 'First pending change' } },
            { type: 'group.meta.update', data: { name: 'Second pending change' } },
          ],
          0,
        );

        if (kind === 'unexpected error') {
          await expect(engine.syncGroup(created.group.groupId)).rejects.toBe(finalPullError);
        } else {
          const outcome = await engine.syncGroup(created.group.groupId);
          if (kind === 'not found') {
            expect(outcome).toEqual({ status: 'expired', groupStatus: 'expired' });
          } else if (kind === 'history conflict') {
            expect(outcome).toMatchObject({
              status: 'synced',
              historyRebuilt: true,
              discardedOutboxCount: 2,
            });
          } else if (kind === 'stale generation') {
            expect(outcome).toMatchObject({ status: 'blocked', pendingCount: 2 });
            expect(pulls).toBeGreaterThan(2);
          } else {
            expect(outcome).toMatchObject({
              status: 'offline_or_error',
              pendingCount: 2,
              error: finalPullError,
            });
          }
        }

        if (kind === 'not found' || kind === 'history conflict') {
          expect(await storage.listOutboxEvents(created.group.groupId)).toEqual([]);
        } else {
          expect(await storage.listOutboxEvents(created.group.groupId)).toEqual(pending);
          expect((await storage.getGroup(created.group.groupId))?.serverLimitReached).toBe(false);
        }
      } finally {
        storage.close();
      }
    },
  );

  it('runs a best-effort final pull and preserves outbox when a push reaches the event limit', async () => {
    const storage = await openFsplitStorage(`test-limit-push-${crypto.randomUUID()}`);
    try {
      // 1. Create and sync an active group (seq 1..3: group.init + 2 participants).
      const serverEvents: ServerEventEnvelope[] = [];
      let listCalls = 0;

      const api: FsplitApiClient = {
        async createGroup(groupId, _token, events) {
          const accepted = events.map((ev, idx) => {
            const seq = idx + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ seq, seqMark, ...ev });
            return { eventId: ev.eventId, seq, seqMark };
          });
          return {
            created: true,
            groupId,
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
          };
        },
        async listEvents(_groupId, _token, afterSeq) {
          listCalls += 1;
          const slice = serverEvents.filter((ev) => ev.seq > afterSeq);
          return {
            events: slice,
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: listCalls >= 2,
            lastActivityAt: 1_800_000_000,
          };
        },
        async appendEvents() {
          throw new ApiError(
            'http',
            409,
            'group_event_limit_reached',
            'Group event limit reached.',
          );
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'Original Trip',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);

      // Simulate a remote event that filled the group on the server right before our push.
      const [alexId, samId] = created.state.activeParticipants.map((p) => p.participantId);
      const remoteExpensePayload: DomainEventPayload = {
        type: 'entry.upsert',
        data: {
          entryId: crypto.randomUUID(),
          kind: 'expense',
          description: 'Remote Final Expense',
          date: '2026-08-05',
          amount: 2000,
          payers: [{ participantId: alexId!, amount: 2000 }],
          split: {
            mode: 'equal',
            participants: [{ participantId: alexId! }, { participantId: samId! }],
          },
          updatedAt: '2026-08-05T12:00:00Z',
        },
      };
      const remoteEnvelope = await encryptEvent(
        created.keys,
        crypto.randomUUID(),
        remoteExpensePayload,
      );

      // Local offline mutations (expense + rename) that will be rejected by 409.
      await engine.enqueueGroupEvents(
        created.group.groupId,
        [
          { type: 'group.meta.update', data: { name: 'Rejected Offline Name' } },
          {
            type: 'entry.upsert',
            data: {
              entryId: crypto.randomUUID(),
              kind: 'expense',
              description: 'Rejected Local Expense',
              date: '2026-08-06',
              amount: 9900,
              payers: [{ participantId: samId!, amount: 9900 }],
              split: {
                mode: 'equal',
                participants: [{ participantId: alexId! }, { participantId: samId! }],
              },
              updatedAt: '2026-08-06T12:00:00Z',
            },
          },
        ],
        0,
      );

      // Add the remote event after initial pull is prepared so only the final pull sees it.
      const origList = api.listEvents.bind(api);
      api.listEvents = async (groupId, token, afterSeq, limit) => {
        if (listCalls === 1) {
          const seq = serverEvents.length + 1;
          serverEvents.push({ seq, seqMark: mockSeqMark(seq), ...remoteEnvelope });
        }
        return origList(groupId, token, afterSeq, limit);
      };

      const outcome = await engine.syncGroup(created.group.groupId);
      expect(outcome).toEqual({
        status: 'blocked',
        groupStatus: 'active',
        pendingCount: 2,
        reason: 'event_limit',
      });
      expect(listCalls).toBe(2); // initial pull + best-effort final pull

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('active');
      expect(loaded?.group.serverLimitReached).toBe(true);
      expect(loaded?.pendingCount).toBe(2);
      expect(loaded?.group.cachedName).toBe('Rejected Offline Name');
      expect(loaded?.state.name).toBe('Rejected Offline Name');
      expect(loaded?.state.entries.map((e) => (e.kind === 'expense' ? e.description : ''))).toEqual(
        expect.arrayContaining(['Remote Final Expense', 'Rejected Local Expense']),
      );
      expect(loaded?.state.totalExpenses).toBe(11_900);
    } finally {
      storage.close();
    }
  });

  it('keeps a limit-reached group readable and retains its outbox without pushing', async () => {
    const storage = await openFsplitStorage(`test-limit-pull-${crypto.randomUUID()}`);
    try {
      const serverEvents: ServerEventEnvelope[] = [];
      let appendCalled = 0;
      let limitReached = false;

      const api: FsplitApiClient = {
        async createGroup(groupId, _token, events) {
          const accepted = events.map((ev, idx) => {
            const seq = idx + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ seq, seqMark, ...ev });
            return { eventId: ev.eventId, seq, seqMark };
          });
          return {
            created: true,
            groupId,
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
          };
        },
        async listEvents(_groupId, _token, afterSeq) {
          return {
            events: serverEvents.filter((ev) => ev.seq > afterSeq),
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached,
            lastActivityAt: 1_800_000_000,
          };
        },
        async appendEvents(_groupId, _token, events) {
          appendCalled += 1;
          if (limitReached) {
            throw new Error('appendEvents must not be called when pull reports limitReached');
          }
          const accepted = events.map((event) => {
            const seq = serverEvents.length + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ ...event, seq, seqMark });
            return { eventId: event.eventId, seq, seqMark };
          });
          return {
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
          };
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'Full Group',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);

      // Enqueue a local offline edit before pulling the limitReached flag.
      await engine.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Should Be Discarded' },
        },
        0,
      );
      limitReached = true;

      const outcome = await engine.syncGroup(created.group.groupId);
      expect(outcome).toEqual({
        status: 'blocked',
        groupStatus: 'active',
        pendingCount: 1,
        reason: 'event_limit',
      });
      expect(appendCalled).toBe(0);

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('active');
      expect(loaded?.group.serverLimitReached).toBe(true);
      expect(loaded?.pendingCount).toBe(1);
      expect(loaded?.group.cachedName).toBe('Should Be Discarded');
      expect(loaded?.state.name).toBe('Should Be Discarded');

      limitReached = false;
      const recovered = await engine.syncGroup(created.group.groupId);
      expect(recovered.status).toBe('synced');
      expect((await storage.getGroup(created.group.groupId))?.serverLimitReached).toBe(false);
      await engine.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Editable Again' },
        },
        0,
      );
    } finally {
      storage.close();
    }
  });

  it('keeps an oversized batch together until enough event capacity is available', async () => {
    const storage = await openFsplitStorage(`test-blocked-batch-${crypto.randomUUID()}`);
    try {
      const server = new MockServer();
      const base = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
      const attempts: string[][] = [];
      const api: FsplitApiClient = {
        createGroup: (groupId, token, events) => base.createGroup(groupId, token, events),
        listEvents: (groupId, token, after, limit, known) =>
          base.listEvents(groupId, token, after, limit, known),
        appendEvents: (groupId, token, events, known) => {
          attempts.push(events.map((event) => event.eventId));
          return base.appendEvents(groupId, token, events, known);
        },
        fetchMeta: () => base.fetchMeta(),
      };
      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'Blocked batch',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);
      server.groupMaxEvents = 4;
      const pending = await engine.enqueueGroupEvents(
        created.group.groupId,
        [
          { type: 'group.meta.update', data: { name: 'First change' } },
          { type: 'group.meta.update', data: { name: 'Second change' } },
        ],
        0,
      );

      expect(await engine.syncGroup(created.group.groupId)).toEqual({
        status: 'blocked',
        groupStatus: 'active',
        pendingCount: 2,
        reason: 'event_limit',
      });
      const ids = pending.map((item) => item.eventId);
      expect(attempts).toEqual([ids]);
      expect((await storage.getGroup(created.group.groupId))?.serverLimitReached).toBe(false);
      expect((await storage.getGroup(created.group.groupId))?.blockedBatchEventIds).toEqual(ids);
      expect(await storage.listOutboxEvents(created.group.groupId)).toEqual(pending);
      expect(server.groups.get(created.group.groupId)?.events).toHaveLength(3);

      await engine.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Later change' },
        },
        0,
      );
      const otherTab = new SyncEngine({ storage, api, pushBatchSize: 1 });
      server.maxBodyBytes = 1;
      expect((await otherTab.syncGroup(created.group.groupId)).status).toBe('offline_or_error');
      expect(attempts.at(-1)).toEqual(ids);
      expect(await storage.countOutboxEvents(created.group.groupId)).toBe(3);

      server.maxBodyBytes = 128 * 1024;
      server.groupMaxEvents = 6;
      expect((await otherTab.syncGroup(created.group.groupId)).status).toBe('synced');
      expect(attempts.slice(-2).map((batch) => batch.length)).toEqual([2, 1]);
      expect(attempts.at(-2)).toEqual(ids);
      expect((await storage.getGroup(created.group.groupId))?.blockedBatchEventIds).toEqual([]);
      expect(await storage.countOutboxEvents(created.group.groupId)).toBe(0);
      expect((await otherTab.loadGroupState(created.group.groupId))?.state.name).toBe(
        'Later change',
      );
    } finally {
      storage.close();
    }
  });

  it('does not split a rejected batch between concurrent tabs', async () => {
    const dbName = `test-concurrent-blocked-batch-${crypto.randomUUID()}`;
    const storage = await openFsplitStorage(dbName);
    const otherStorage = await openFsplitStorage(dbName);
    let releaseFirst!: () => void;
    let signalFirst!: () => void;
    let signalSecond!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      signalFirst = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondWaiting = new Promise<void>((resolve) => {
      signalSecond = resolve;
    });
    try {
      const server = new MockServer();
      const base = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
      const attempts: string[][] = [];
      const api: FsplitApiClient = {
        createGroup: (groupId, token, events) => base.createGroup(groupId, token, events),
        listEvents: (groupId, token, after, limit, known) =>
          base.listEvents(groupId, token, after, limit, known),
        async appendEvents(groupId, token, events, known) {
          attempts.push(events.map((event) => event.eventId));
          if (attempts.length === 1) {
            signalFirst();
            await firstGate;
          }
          return base.appendEvents(groupId, token, events, known);
        },
        fetchMeta: () => base.fetchMeta(),
      };
      const engine = new SyncEngine({ storage, api });
      const otherTab = new SyncEngine({ storage: otherStorage, api, pushBatchSize: 1 });
      const created = await engine.createLocalGroup({
        name: 'Concurrent blocked batch',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);
      server.groupMaxEvents = 4;
      const pending = await engine.enqueueGroupEvents(
        created.group.groupId,
        [
          { type: 'group.meta.update', data: { name: 'First change' } },
          { type: 'group.meta.update', data: { name: 'Second change' } },
        ],
        0,
      );
      const requestLock = otherStorage.withGroupPushLock.bind(otherStorage);
      vi.spyOn(otherStorage, 'withGroupPushLock').mockImplementation((groupId, operation) => {
        signalSecond();
        return requestLock(groupId, operation);
      });

      const firstSync = engine.syncGroup(created.group.groupId);
      let secondSync: ReturnType<typeof otherTab.syncGroup> | undefined;
      try {
        await firstStarted;
        secondSync = otherTab.syncGroup(created.group.groupId);
        await secondWaiting;
        expect(attempts).toEqual([pending.map((event) => event.eventId)]);
        releaseFirst();
        expect(await firstSync).toMatchObject({ status: 'blocked', pendingCount: 2 });
        expect(await secondSync).toMatchObject({ status: 'blocked', pendingCount: 2 });
        expect(attempts).toEqual([
          pending.map((event) => event.eventId),
          pending.map((event) => event.eventId),
        ]);
        expect(await storage.listOutboxEvents(created.group.groupId)).toEqual(pending);
        expect(server.groups.get(created.group.groupId)?.events).toHaveLength(3);
      } finally {
        releaseFirst();
        await firstSync;
        await secondSync;
      }
    } finally {
      releaseFirst();
      vi.restoreAllMocks();
      storage.close();
      otherStorage.close();
    }
  });

  it('marks the group read-only when a successful push reaches the event limit', async () => {
    const storage = await openFsplitStorage(`test-limit-successful-push-${crypto.randomUUID()}`);
    try {
      const serverEvents: ServerEventEnvelope[] = [];
      const maxEvents = 4;
      const api: FsplitApiClient = {
        async createGroup(groupId, _token, events) {
          const accepted = events.map((ev, idx) => {
            const seq = idx + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ seq, seqMark, ...ev });
            return { eventId: ev.eventId, seq, seqMark };
          });
          return {
            created: true,
            groupId,
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
            limitReached: serverEvents.length >= maxEvents,
          };
        },
        async listEvents(_groupId, _token, afterSeq) {
          return {
            events: serverEvents.filter((ev) => ev.seq > afterSeq),
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: serverEvents.length >= maxEvents,
            lastActivityAt: 1_800_000_000,
          };
        },
        async appendEvents(_groupId, _token, events) {
          const accepted = events.map((event) => {
            const seq = serverEvents.length + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ ...event, seq, seqMark });
            return { eventId: event.eventId, seq, seqMark };
          });
          return {
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
            limitReached: serverEvents.length >= maxEvents,
          };
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'Event limit',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);

      await engine.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'At the event limit' },
        },
        0,
      );
      const outcome = await engine.syncGroup(created.group.groupId);

      expect(outcome.status).toBe('synced');
      expect((await storage.getGroup(created.group.groupId))?.serverLimitReached).toBe(true);
      await expect(
        engine.enqueueGroupEvent(
          created.group.groupId,
          {
            type: 'group.meta.update',
            data: { name: 'Must remain read-only' },
          },
          0,
        ),
      ).rejects.toMatchObject({ code: 'group_read_only' });
    } finally {
      storage.close();
    }
  });

  it('opens a limit-reached group as active and read-only', async () => {
    const storageA = await openFsplitStorage(`test-open-limit-a-${crypto.randomUUID()}`);
    const storageB = await openFsplitStorage(`test-open-limit-b-${crypto.randomUUID()}`);
    try {
      const serverEvents: ServerEventEnvelope[] = [];
      const api: FsplitApiClient = {
        async createGroup(groupId, _token, events) {
          const accepted = events.map((ev, idx) => {
            const seq = idx + 1;
            const seqMark = mockSeqMark(seq);
            serverEvents.push({ seq, seqMark, ...ev });
            return { eventId: ev.eventId, seq, seqMark };
          });
          return {
            created: true,
            groupId,
            accepted,
            lastSeq: serverEvents.length,
            lastActivityAt: 1_800_000_000,
          };
        },
        async listEvents(_groupId, _token, afterSeq) {
          return {
            events: serverEvents.filter((ev) => ev.seq > afterSeq),
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: true,
            lastActivityAt: 1_800_000_000,
          };
        },
        async appendEvents() {
          throw new Error('Unexpected appendEvents');
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engineA = new SyncEngine({ storage: storageA, api });
      const created = await engineA.createLocalGroup({
        name: 'Read-Only Shared Trip',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engineA.syncGroup(created.group.groupId);

      const engineB = new SyncEngine({ storage: storageB, api });
      const opened = await engineB.openGroupFromSecret(created.keys.secret);
      expect(opened.status).toBe('opened');
      if (opened.status === 'opened') {
        expect(opened.group.status).toBe('active');
        expect(opened.group.serverLimitReached).toBe(true);
        expect(opened.state.name).toBe('Read-Only Shared Trip');
      }

      const storedOnB = await storageB.getGroup(created.group.groupId);
      expect(storedOnB?.status).toBe('active');
      expect(storedOnB?.serverLimitReached).toBe(true);
    } finally {
      storageA.close();
      storageB.close();
    }
  });

  it('clears remaining outbox events when an active group transitions to expired on 404', async () => {
    const storage = await openFsplitStorage(`test-404-clear-outbox-${crypto.randomUUID()}`);
    try {
      let expiredOnServer = false;
      const api: FsplitApiClient = {
        async createGroup(groupId, _token, events) {
          return {
            created: true,
            groupId,
            accepted: events.map((ev, idx) => ({
              eventId: ev.eventId,
              seq: idx + 1,
              seqMark: mockSeqMark(idx + 1),
            })),
            lastSeq: events.length,
            lastActivityAt: 1_800_000_000,
          };
        },
        async listEvents() {
          if (expiredOnServer) {
            throw new ApiError('http', 404, 'group_not_found', 'Expired');
          }
          return {
            events: [],
            lastSeq: 3,
            hasMore: false,
            limitReached: false,
            lastActivityAt: 1_800_000_000,
          };
        },
        async appendEvents() {
          throw new ApiError('http', 404, 'group_not_found', 'Expired');
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'TTL Trip',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });
      await engine.syncGroup(created.group.groupId);

      // Enqueue offline mutation after TTL expiry on server.
      await engine.enqueueGroupEvent(
        created.group.groupId,
        {
          type: 'group.meta.update',
          data: { name: 'Stale Offline Rename' },
        },
        0,
      );
      expiredOnServer = true;

      const outcome = await engine.syncGroup(created.group.groupId);
      expect(outcome).toEqual({ status: 'expired', groupStatus: 'expired' });

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('expired');
      expect(loaded?.pendingCount).toBe(0);
      expect(loaded?.group.cachedName).toBe('TTL Trip');
    } finally {
      storage.close();
    }
  });

  it('preserves local_pending group and outbox when POST /api/v1/groups fails with 409 group_event_limit_reached', async () => {
    const storage = await openFsplitStorage(`test-local-pending-limit-${crypto.randomUUID()}`);
    try {
      const api: FsplitApiClient = {
        async createGroup() {
          throw new ApiError(
            'http',
            409,
            'group_event_limit_reached',
            'Batch exceeds group event limit.',
          );
        },
        async listEvents() {
          throw new Error('Unexpected listEvents');
        },
        async appendEvents() {
          throw new Error('Unexpected appendEvents');
        },
        async fetchMeta() {
          return { protocolVersion: 1, announcement: null };
        },
      };

      const engine = new SyncEngine({ storage, api });
      const created = await engine.createLocalGroup({
        name: 'Local Only Trip',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      });

      const outcome = await engine.syncGroup(created.group.groupId);
      expect(outcome.status).toBe('conflict');
      if (outcome.status === 'conflict') {
        expect(outcome.groupStatus).toBe('local_pending');
        expect(outcome.pendingCount).toBe(3); // group.init + 2 participants
        expect(outcome.error.isEventLimitReached).toBe(true);
      }

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('local_pending');
      expect(loaded?.pendingCount).toBe(3);
      expect(loaded?.state.activeParticipants).toHaveLength(2);
    } finally {
      storage.close();
    }
  });
});
