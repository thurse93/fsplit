import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { encryptEvent } from '../crypto';
import type { DomainEventPayload } from '../domain';
import { openFsplitStorage } from '../storage';
import { ApiError, FsplitApiClient, SyncEngine, type ServerEventEnvelope } from './index';
import { mockSeqMark } from './syncTestFixtures';

describe('Event limit & expired outbox cleanup lifecycle', () => {
  it('runs a best-effort final pull, clears outbox, reconciles cachedName, and marks expired on 409 group_event_limit_reached during push', async () => {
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
      await engine.enqueueGroupEvents(created.group.groupId, [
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
      ]);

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
      expect(outcome).toEqual({ status: 'expired', groupStatus: 'expired' });
      expect(listCalls).toBe(2); // initial pull + best-effort final pull

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('expired');
      expect(loaded?.pendingCount).toBe(0);
      expect(loaded?.group.cachedName).toBe('Original Trip');
      expect(loaded?.state.name).toBe('Original Trip');
      // Only the confirmed remote expense exists; the rejected 99.00 EUR outbox entry is gone.
      expect(loaded?.state.entries.map((e) => (e.kind === 'expense' ? e.description : ''))).toEqual(
        ['Remote Final Expense'],
      );
      expect(loaded?.state.totalExpenses).toBe(2000);
    } finally {
      storage.close();
    }
  });

  it('transitions active group to expired and clears outbox without pushing when pull reports limitReached=true', async () => {
    const storage = await openFsplitStorage(`test-limit-pull-${crypto.randomUUID()}`);
    try {
      const serverEvents: ServerEventEnvelope[] = [];
      let appendCalled = 0;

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
          appendCalled += 1;
          throw new Error('appendEvents must not be called when pull reports limitReached');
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
      await engine.enqueueGroupEvent(created.group.groupId, {
        type: 'group.meta.update',
        data: { name: 'Should Be Discarded' },
      });

      const outcome = await engine.syncGroup(created.group.groupId);
      expect(outcome).toEqual({ status: 'expired', groupStatus: 'expired' });
      expect(appendCalled).toBe(0);

      const loaded = await engine.loadGroupState(created.group.groupId);
      expect(loaded?.group.status).toBe('expired');
      expect(loaded?.pendingCount).toBe(0);
      expect(loaded?.group.cachedName).toBe('Full Group');
    } finally {
      storage.close();
    }
  });

  it('opens a newly joined group directly as expired when openGroupFromSecret receives limitReached=true', async () => {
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
        expect(opened.group.status).toBe('expired');
        expect(opened.state.name).toBe('Read-Only Shared Trip');
      }

      const storedOnB = await storageB.getGroup(created.group.groupId);
      expect(storedOnB?.status).toBe('expired');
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
      await engine.enqueueGroupEvent(created.group.groupId, {
        type: 'group.meta.update',
        data: { name: 'Stale Offline Rename' },
      });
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
