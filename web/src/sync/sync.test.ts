import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  generateGroupSecret,
  type EncryptedEventEnvelope,
  decryptEvent,
  encryptEvent,
} from '../crypto';
import {
  ConfirmedDomainEvent,
  DomainError,
  DomainEventPayload,
  projectGroupState,
  PROJECTION_VERSION,
} from '../domain';
import {
  FsplitStorage,
  importLinksIntoStorage,
  LINKS_EXPORT_FORMAT,
  LINKS_EXPORT_VERSION,
  openFsplitStorage,
} from '../storage';
import {
  ApiError,
  DEFAULT_PULL_LIMIT,
  FetchApiClient,
  MAX_EVENTS_PER_PUSH,
  MAX_PUSH_BODY_BYTES,
  measurePushBodyBytes,
  parseAnnouncementText,
  parseSafeHttpUrl,
  SyncEngine,
  type MetaLegalResponse,
  type ServerAnnouncement,
  type ServerEventEnvelope,
  FsplitApiClient,
  parseMetaLimits,
} from './index';
import { classifySyncApiError } from './syncTransitions';

let dbCounter = 0;

function nextDbName(): string {
  dbCounter += 1;
  return `fsplit_test_sync_${Date.now()}_${dbCounter}`;
}

interface MockServerGroup {
  accessToken: string;
  events: ServerEventEnvelope[];
  expired: boolean;
}

interface RecordedPushRequest {
  readonly path: string;
  readonly bytes: number;
  readonly eventCount: number;
  readonly status: number;
}

const SERVER_MAX_BODY_BYTES = 128 * 1024;
const utf8Encoder = new TextEncoder();

/**
 * In-memory simulation of the Go HTTP API matching docs/protocol.md.
 */
class MockServer {
  readonly groups = new Map<string, MockServerGroup>();
  announcement: ServerAnnouncement | null = null;
  popularCurrencies: readonly string[] = ['USD', 'EUR', 'GBP'];
  legal: MetaLegalResponse | undefined = { privacyUrl: null, imprintUrl: null };
  offline = false;
  failNextPushAfterWrite = false;
  requestCount = 0;

  maxBodyBytes = SERVER_MAX_BODY_BYTES;
  readonly recordedPushRequests: RecordedPushRequest[] = [];
  readonly recordedPullLimits: number[] = [];

  readonly fetchFn: typeof fetch = async (input, init) => {
    this.requestCount += 1;

    if (this.offline) {
      throw new TypeError('Failed to fetch');
    }

    const url = new URL(
      typeof input === 'string' ? input : input.toString(),
      'https://fsplit.test',
    );
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const authHeader = headers.get('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

    if (method === 'GET' && url.pathname === '/api/v1/meta') {
      return this.jsonResponse(200, {
        protocolVersion: 1,
        announcement: this.announcement,
        popularCurrencies: this.popularCurrencies,
        ...(this.legal !== undefined ? { legal: this.legal } : {}),
      });
    }

    if (method === 'POST' && url.pathname === '/api/v1/groups') {
      if (!token) {
        return this.errorResponse(401, 'unauthorized', 'Missing token.');
      }
      const rawBody = String(init?.body ?? '{}');
      const bodyBytes = utf8Encoder.encode(rawBody).byteLength;
      const body = JSON.parse(rawBody) as {
        groupId: string;
        events: EncryptedEventEnvelope[];
      };

      if (bodyBytes > this.maxBodyBytes) {
        this.recordedPushRequests.push({
          path: url.pathname,
          bytes: bodyBytes,
          eventCount: body.events.length,
          status: 413,
        });
        return this.errorResponse(413, 'payload_too_large', 'Request body too large.');
      }

      if (body.events.length < 1 || body.events.length > MAX_EVENTS_PER_PUSH) {
        this.recordedPushRequests.push({
          path: url.pathname,
          bytes: bodyBytes,
          eventCount: body.events.length,
          status: 400,
        });
        return this.errorResponse(400, 'invalid_request', 'Too many events.');
      }

      const existing = this.groups.get(body.groupId);
      if (existing) {
        const firstStored = existing.events[0];
        const firstIncoming = body.events[0];
        if (
          existing.expired ||
          existing.accessToken !== token ||
          !firstStored ||
          !firstIncoming ||
          firstStored.eventId !== firstIncoming.eventId
        ) {
          this.recordedPushRequests.push({
            path: url.pathname,
            bytes: bodyBytes,
            eventCount: body.events.length,
            status: 409,
          });
          return this.errorResponse(409, 'group_conflict', 'Conflict.');
        }

        const accepted = this.appendIdempotent(existing, body.events);
        this.recordedPushRequests.push({
          path: url.pathname,
          bytes: bodyBytes,
          eventCount: body.events.length,
          status: 200,
        });
        return this.jsonResponse(200, {
          groupId: body.groupId,
          accepted,
          lastSeq: existing.events.length,
        });
      }

      const group: MockServerGroup = { accessToken: token, events: [], expired: false };
      this.groups.set(body.groupId, group);
      const accepted = this.appendIdempotent(group, body.events);

      if (this.failNextPushAfterWrite) {
        this.failNextPushAfterWrite = false;
        throw new TypeError('Connection reset after write');
      }

      this.recordedPushRequests.push({
        path: url.pathname,
        bytes: bodyBytes,
        eventCount: body.events.length,
        status: 201,
      });
      return this.jsonResponse(201, {
        groupId: body.groupId,
        accepted,
        lastSeq: group.events.length,
      });
    }

    const eventsMatch = /^\/api\/v1\/groups\/([^/]+)\/events$/.exec(url.pathname);
    if (eventsMatch) {
      const groupId = decodeURIComponent(eventsMatch[1] ?? '');
      if (!token) {
        return this.errorResponse(401, 'unauthorized', 'Missing token.');
      }

      const group = this.groups.get(groupId);
      if (!group || group.expired || group.accessToken !== token) {
        return this.errorResponse(404, 'group_not_found', 'Not found.');
      }

      if (method === 'GET') {
        const after = Number.parseInt(url.searchParams.get('after') ?? '0', 10);
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? DEFAULT_PULL_LIMIT : Number.parseInt(rawLimit, 10);
        if (!Number.isInteger(limit) || limit < 1 || limit > DEFAULT_PULL_LIMIT) {
          return this.errorResponse(400, 'invalid_request', 'Invalid limit.');
        }
        this.recordedPullLimits.push(limit);
        const remaining = group.events.filter((ev) => ev.seq > after);
        const slice = remaining.slice(0, limit);
        return this.jsonResponse(200, {
          events: slice,
          lastSeq: group.events.length,
          hasMore: remaining.length > limit,
        });
      }

      if (method === 'POST') {
        const rawBody = String(init?.body ?? '{}');
        const bodyBytes = utf8Encoder.encode(rawBody).byteLength;
        const body = JSON.parse(rawBody) as {
          events: EncryptedEventEnvelope[];
        };
        if (bodyBytes > this.maxBodyBytes) {
          this.recordedPushRequests.push({
            path: url.pathname,
            bytes: bodyBytes,
            eventCount: body.events.length,
            status: 413,
          });
          return this.errorResponse(413, 'payload_too_large', 'Request body too large.');
        }
        if (body.events.length < 1 || body.events.length > MAX_EVENTS_PER_PUSH) {
          this.recordedPushRequests.push({
            path: url.pathname,
            bytes: bodyBytes,
            eventCount: body.events.length,
            status: 400,
          });
          return this.errorResponse(400, 'invalid_request', 'Too many events.');
        }
        const accepted = this.appendIdempotent(group, body.events);

        if (this.failNextPushAfterWrite) {
          this.failNextPushAfterWrite = false;
          throw new TypeError('Connection reset after write');
        }

        this.recordedPushRequests.push({
          path: url.pathname,
          bytes: bodyBytes,
          eventCount: body.events.length,
          status: 200,
        });
        return this.jsonResponse(200, {
          accepted,
          lastSeq: group.events.length,
        });
      }
    }

    return this.errorResponse(404, 'not_found', 'Not found.');
  };

  private appendIdempotent(
    group: MockServerGroup,
    incoming: readonly EncryptedEventEnvelope[],
  ): { eventId: string; seq: number }[] {
    const accepted: { eventId: string; seq: number }[] = [];
    for (const ev of incoming) {
      const existing = group.events.find((stored) => stored.eventId === ev.eventId);
      if (existing) {
        accepted.push({ eventId: existing.eventId, seq: existing.seq });
        continue;
      }
      const nextSeq = group.events.length + 1;
      group.events.push({ ...ev, seq: nextSeq });
      accepted.push({ eventId: ev.eventId, seq: nextSeq });
    }
    return accepted;
  }

  private jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  private errorResponse(status: number, code: string, message: string): Response {
    return this.jsonResponse(status, { error: { code, message } });
  }
}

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
    await engineA.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'Dolomites 2026' },
    });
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
    await engineB.enqueueGroupEvent(created.group.groupId, expensePayload);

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
    await engineA.enqueueGroupEvents(created.group.groupId, fortyOneRenames);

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
    await engineA.enqueueGroupEvents(created.group.groupId, remainingRenames);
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

    const outbox = await engineA.enqueueGroupEvents(created.group.groupId, largePayloads);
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
    await engineA.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'Late Offline Rename' },
    });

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
      engineA.enqueueGroupEvent(created.group.groupId, {
        type: 'group.meta.update',
        data: { name: 'Should Fail' },
      }),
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

    await engineA.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'Renamed By A' },
    });
    await engineB.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'Renamed By B' },
    });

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

  it('fetches, dismisses, and re-shows operator announcements when the announcement ID changes', async () => {
    server.announcement = {
      id: 'hash-1',
      text: 'Wartung am **Sonntag** unter [Status](https://status.example.org).',
    };

    const first = await engineA.fetchInstanceMeta();
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.announcement?.id).toBe('hash-1');
      expect(first.announcement?.tokens).toEqual([
        { type: 'text', text: 'Wartung am ' },
        { type: 'bold', text: 'Sonntag' },
        { type: 'text', text: ' unter ' },
        { type: 'link', label: 'Status', href: 'https://status.example.org/' },
        { type: 'text', text: '.' },
      ]);
    }

    await engineA.dismissAnnouncement('hash-1');
    const dismissed = await engineA.fetchInstanceMeta();
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.announcement).toBeNull();
    }

    // New announcement text/ID reappears automatically.
    server.announcement = { id: 'hash-2', text: 'Update *abgeschlossen*.' };
    const second = await engineA.fetchInstanceMeta();
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.announcement?.id).toBe('hash-2');
    }

    // Offline mode never serves stale announcements.
    server.offline = true;
    expect(await engineA.fetchInstanceMeta()).toEqual({ ok: false });
  });

  it('fetches and caches normalized popularCurrencies in appState and preserves cache offline', async () => {
    server.announcement = { id: 'hash-meta-1', text: 'Wartung' };
    server.popularCurrencies = [' chf ', 'eur', 'CHF', 'INVALID', 'usd'];

    const first = await engineA.fetchInstanceMeta();
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.announcement?.id).toBe('hash-meta-1');
      expect(first.popularCurrencies).toEqual(['CHF', 'EUR', 'USD']);
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(
      JSON.stringify(['CHF', 'EUR', 'USD']),
    );

    // Offline errors return { ok: false } without clearing cached popular currencies.
    server.offline = true;
    const offlineResult = await engineA.fetchInstanceMeta();
    expect(offlineResult).toEqual({ ok: false });
    expect(await storageA.getAppState('popularCurrencies')).toBe(
      JSON.stringify(['CHF', 'EUR', 'USD']),
    );

    // Reconnecting with updated server config overwrites the cache cleanly.
    server.offline = false;
    server.popularCurrencies = ['USD', 'EUR'];
    const refreshed = await engineA.fetchInstanceMeta();
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.popularCurrencies).toEqual(['USD', 'EUR']);
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['USD', 'EUR']));
  });

  it('keeps previously cached popularCurrencies when /api/v1/meta sends empty or invalid codes', async () => {
    server.popularCurrencies = ['CHF', 'EUR'];
    await engineA.fetchInstanceMeta();

    server.popularCurrencies = [];
    const empty = await engineA.fetchInstanceMeta();
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.popularCurrencies).toBeUndefined();
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['CHF', 'EUR']));

    server.popularCurrencies = ['INVALID'];
    const invalid = await engineA.fetchInstanceMeta();
    expect(invalid.ok).toBe(true);
    if (invalid.ok) {
      expect(invalid.popularCurrencies).toBeUndefined();
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['CHF', 'EUR']));
  });

  it('defensively validates legal URLs from /api/v1/meta without persisting them to IndexedDB', async () => {
    const setAppStateSpy = vi.spyOn(storageA, 'setAppState');
    server.popularCurrencies = ['EUR'];
    server.legal = {
      privacyUrl: '  https://legal.example.com/privacy  ',
      imprintUrl: 'javascript:alert(1)',
    };

    const result = await engineA.fetchInstanceMeta();
    expect(result).toEqual({
      ok: true,
      announcement: null,
      popularCurrencies: ['EUR'],
      legal: {
        privacyUrl: 'https://legal.example.com/privacy',
        imprintUrl: null,
      },
      limits: {
        groupTtlDays: null,
        groupMaxEvents: null,
      },
    });
    expect(setAppStateSpy).toHaveBeenCalledTimes(1);
    expect(setAppStateSpy).toHaveBeenCalledWith('popularCurrencies', JSON.stringify(['EUR']));
  });

  it('treats missing or malformed legal payloads from /api/v1/meta as null links', async () => {
    server.legal = undefined;
    const missing = await engineA.fetchInstanceMeta();
    expect(missing).toMatchObject({
      ok: true,
      legal: { privacyUrl: null, imprintUrl: null },
    });

    const malformedApi = new FetchApiClient({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            protocolVersion: 1,
            announcement: null,
            legal: { privacyUrl: 42, imprintUrl: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      baseUrl: 'https://fsplit.test',
    });
    const malformedEngine = new SyncEngine({ storage: storageA, api: malformedApi });
    const malformed = await malformedEngine.fetchInstanceMeta();
    expect(malformed).toMatchObject({
      ok: true,
      legal: { privacyUrl: null, imprintUrl: null },
    });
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

  it('skips corrupt confirmed events during pull without persisting them and still advances lastSyncedSeq', async () => {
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
      eventId: crypto.randomUUID(),
      v: 1,
      iv: 'AAAAAAAAAAAAAAAA',
      payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    });

    // Device B pushes a valid rename (seq 5); its pull skips seq 4 and advances lastSyncedSeq.
    await engineB.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'After Corrupt Event' },
    });
    const syncB = await engineB.syncGroup(created.group.groupId);
    expect(syncB).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 0,
      pushedCount: 1,
      lastSyncedSeq: 5,
      skippedCorruptCount: 1,
    });

    // Device A pulls seq 4 (corrupt, skipped) and seq 5 (valid, persisted).
    const syncA = await engineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 1,
      pushedCount: 0,
      lastSyncedSeq: 5,
      skippedCorruptCount: 1,
    });

    // Corrupt seq 4 must NOT be persisted in IndexedDB, while lastSyncedSeq advanced to 5.
    const confirmedA = await storageA.listConfirmedEvents(created.group.groupId);
    expect(confirmedA.map((ev) => ev.seq)).toEqual([1, 2, 3, 5]);
    expect((await storageA.getGroup(created.group.groupId))?.lastSyncedSeq).toBe(5);

    const loadedA = await engineA.loadGroupState(created.group.groupId);
    expect(loadedA?.state.name).toBe('After Corrupt Event');
    expect(loadedA?.skippedCorruptCount).toBe(0);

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
        eventId: crypto.randomUUID(),
        v: 1,
        iv: 'AAAAAAAAAAAAAAAA',
        payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      {
        seq: 5,
        eventId: crypto.randomUUID(),
        v: 1,
        iv: 'AAAAAAAAAAAAAAAA',
        payload: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      },
    );

    await paginatedEngineB.enqueueGroupEvent(created.group.groupId, {
      type: 'group.meta.update',
      data: { name: 'Page 2 Survived' },
    });
    await paginatedEngineB.syncGroup(created.group.groupId);

    const syncA = await paginatedEngineA.syncGroup(created.group.groupId);
    expect(syncA).toEqual({
      status: 'synced',
      groupStatus: 'active',
      pulledCount: 1,
      pushedCount: 0,
      lastSyncedSeq: 6,
      skippedCorruptCount: 2,
    });

    const confirmedA = await storageA.listConfirmedEvents(created.group.groupId);
    expect(confirmedA.map((ev) => ev.seq)).toEqual([1, 2, 3, 6]);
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
      eventId: crypto.randomUUID(),
      v: 1,
      iv: 'AAAAAAAAAAAAAAAA',
      payload: 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
    });

    // Opening with valid group.init + corrupt seq 4 succeeds and does not persist seq 4.
    const openedB = await engineB.openGroupFromSecret(created.keys.secret);
    expect(openedB.status).toBe('opened');
    if (openedB.status === 'opened') {
      expect(openedB.state.name).toBe('Remote Partial Corrupt');
      expect(openedB.group.lastSyncedSeq).toBe(4);
      expect(openedB.skippedCorruptCount).toBe(1);
    }
    expect((await storageB.listConfirmedEvents(created.group.groupId)).map((ev) => ev.seq)).toEqual(
      [1, 2, 3],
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
          eventId: crypto.randomUUID(),
          v: 1,
          iv: 'AAAAAAAAAAAAAAAA',
          payload: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
        },
      ],
      4,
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
    expect(result.status).toBe('opened');
    if (result.status !== 'opened') return;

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
    await engineA.enqueueGroupEvents(groupId, expensePayloads);
    expect((await engineA.syncGroup(groupId)).status).toBe('synced');

    // Warm confirmed projection snapshot on Device A up to seq 8.
    const warmLoaded = await engineA.loadGroupState(groupId);
    expect(warmLoaded?.state.entries).toHaveLength(5);
    expect((await storageA.getProjection(groupId))?.projectedSeq).toBe(8);

    // Device B opens the group and pushes 2 remote events (seq 9: rename, seq 10: expense).
    expect((await engineB.openGroupFromSecret(created.keys.secret)).status).toBe('opened');
    await engineB.enqueueGroupEvents(groupId, [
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
    ]);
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
    await engineA.enqueueGroupEvent(groupId, {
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
    });
    const loadedWithOutbox = await engineA.loadGroupState(groupId);
    expect(loadedWithOutbox?.pendingCount).toBe(1);
    expect(loadedWithOutbox?.state.entries).toHaveLength(1);
    expect(await storageA.getProjection(groupId)).toEqual(snapshotBeforeOutbox);

    // A future protocol version envelope (v=2) advances projectedSeq silently without warning.
    server.groups.get(groupId)?.events.push({
      seq: 4,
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

describe('parseAnnouncementText (XSS-safe token parser)', () => {
  it('parses bold, italic, and valid http/https links', () => {
    const tokens = parseAnnouncementText(
      'Check **bold**, *italic*, and [docs](https://example.org/help?x=1).',
    );
    expect(tokens).toEqual([
      { type: 'text', text: 'Check ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ', ' },
      { type: 'italic', text: 'italic' },
      { type: 'text', text: ', and ' },
      { type: 'link', label: 'docs', href: 'https://example.org/help?x=1' },
      { type: 'text', text: '.' },
    ]);
  });

  it('treats HTML tags, javascript/data URLs, and unclosed markers strictly as plain text', () => {
    const xssInput =
      '<script>alert(1)</script> [bad](javascript:alert(1)) [bad2](data:text/html,hi) **unclosed *ok*';
    const tokens = parseAnnouncementText(xssInput);
    expect(tokens).toEqual([
      {
        type: 'text',
        text: '<script>alert(1)</script> [bad](javascript:alert(1)) [bad2](data:text/html,hi) **unclosed ',
      },
      { type: 'italic', text: 'ok' },
    ]);
  });
});

describe('parseSafeHttpUrl', () => {
  it('accepts valid http/https URLs up to 2048 chars and trims surrounding whitespace', () => {
    const maxValid = `https://legal.example.com/${'a'.repeat(2048 - 'https://legal.example.com/'.length)}`;
    expect(parseSafeHttpUrl('  https://legal.example.com/privacy?a=1#s  ')).toBe(
      'https://legal.example.com/privacy?a=1#s',
    );
    expect(parseSafeHttpUrl('http://legal.example.com:8080/imprint')).toBe(
      'http://legal.example.com:8080/imprint',
    );
    expect(parseSafeHttpUrl(maxValid)).toBe(maxValid);
  });

  it('rejects non-http(s) schemes, relative paths, control chars, whitespace, and overly long URLs', () => {
    const tooLong = `https://legal.example.com/${'a'.repeat(2049 - 'https://legal.example.com/'.length)}`;
    for (const invalid of [
      null,
      undefined,
      123,
      '',
      '   ',
      '/privacy',
      '//legal.example.com/privacy',
      'javascript:alert(1)',
      'data:text/html,hi',
      'mailto:ops@example.com',
      'ftp://legal.example.com/privacy',
      'https://legal.example.com/my privacy',
      'https://legal.example.com/privacy\nnext',
      'https://legal.example.com/privacy\u0000',
      'https://legal.example.com/privacy\u007f',
      tooLong,
    ]) {
      expect(parseSafeHttpUrl(invalid)).toBeNull();
    }
  });
});

describe('SyncEngine write-path validation & metadata patching', () => {
  const unusedApi: FsplitApiClient = {
    async createGroup() {
      throw new Error('Unexpected createGroup call');
    },
    async listEvents() {
      throw new Error('Unexpected listEvents call');
    },
    async appendEvents() {
      throw new Error('Unexpected appendEvents call');
    },
    async fetchMeta() {
      throw new Error('Unexpected fetchMeta call');
    },
  };

  let storage: FsplitStorage | undefined;

  afterEach(() => {
    storage?.close();
    storage = undefined;
  });

  it('rejects invalid payloads fail-fast before encryption, outbox write, or cachedName change', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    let idCalls = 0;
    const engine = new SyncEngine({
      storage,
      api: unusedApi,
      generateId: () => {
        idCalls += 1;
        return `00000000-0000-4000-8000-${String(idCalls).padStart(12, '0')}`;
      },
    });

    const created = await engine.createLocalGroup({
      name: 'Original Trip',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const outboxCountBefore = await storage.countOutboxEvents(created.group.groupId);
    const idCallsBefore = idCalls;

    // Mix a valid group.meta.update with an invalid payload to verify atomicity / fail-fast.
    const invalidBatch: readonly DomainEventPayload[] = [
      { type: 'group.meta.update', data: { name: 'Should Not Persist' } },
      { type: 'group.meta.update', data: { name: '   ' } },
    ];

    let caught: unknown;
    try {
      await engine.enqueueGroupEvents(created.group.groupId, invalidBatch);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DomainError);
    expect((caught as DomainError).code).toBe('invalid_event_payload');

    // No event IDs were generated (nothing reached encryptEvent) and storage remained untouched.
    expect(idCalls).toBe(idCallsBefore);
    expect(await storage.countOutboxEvents(created.group.groupId)).toBe(outboxCountBefore);
    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Original Trip');
  });

  it('rejects invalid entry.upsert payloads before touching IndexedDB', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: 'Dinner Club',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const outboxCountBefore = await storage.countOutboxEvents(created.group.groupId);

    const invalidExpense: DomainEventPayload = {
      type: 'entry.upsert',
      data: {
        entryId: crypto.randomUUID(),
        kind: 'expense',
        description: 'Zero amount expense',
        date: '2026-08-02',
        amount: 0,
        payers: [{ participantId: created.group.selfParticipantId ?? 'p1', amount: 0 }],
        split: {
          mode: 'equal',
          participants: [{ participantId: created.group.selfParticipantId ?? 'p1' }],
        },
        updatedAt: '2026-08-02T12:00:00Z',
      },
    };

    await expect(
      engine.enqueueGroupEvent(created.group.groupId, invalidExpense),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    expect(await storage.countOutboxEvents(created.group.groupId)).toBe(outboxCountBefore);
  });

  it('persists identical normalized values in both encrypted outbox payload and cachedName patch', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: '  Italy 2026  ',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['  Alex  ', '  Sam  '],
      selfParticipantIndex: 0,
    });

    expect(created.group.cachedName).toBe('Italy 2026');
    expect(created.state.name).toBe('Italy 2026');
    expect(created.state.activeParticipants.map((p) => p.name)).toEqual(['Alex', 'Sam']);

    const enqueued = await engine.enqueueGroupEvents(created.group.groupId, [
      { type: 'group.meta.update', data: { name: '  First Rename  ' } },
      { type: 'group.meta.update', data: { name: '  Toskana 2026  ' } },
    ]);

    expect(enqueued).toHaveLength(2);
    const secondEnvelope = enqueued[1];
    if (!secondEnvelope) {
      throw new Error('Expected second enqueued outbox envelope.');
    }

    const decryptedPayload = await decryptEvent(created.keys, secondEnvelope);
    expect(decryptedPayload).toEqual({
      type: 'group.meta.update',
      data: { name: 'Toskana 2026' },
    });

    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Toskana 2026');
  });

  it('does not alter cachedName when enqueuing non-metadata events', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    const created = await engine.createLocalGroup({
      name: 'Weekend Cabin',
      currencyCode: 'EUR',
      minorUnitDigits: 2,
      participantNames: ['Alex', 'Sam'],
      selfParticipantIndex: 0,
    });

    const enqueued = await engine.enqueueGroupEvent(created.group.groupId, {
      type: 'participant.upsert',
      data: {
        participantId: crypto.randomUUID(),
        name: '  Chris  ',
      },
    });

    const decryptedPayload = await decryptEvent(created.keys, enqueued);
    expect(decryptedPayload).toMatchObject({
      type: 'participant.upsert',
      data: { name: 'Chris' },
    });

    const storedGroup = await storage.getGroup(created.group.groupId);
    expect(storedGroup?.cachedName).toBe('Weekend Cabin');
  });

  it('validates createLocalGroup inputs fail-fast without persisting anything on invalid data', async () => {
    storage = await openFsplitStorage(`fsplit-wp02-${crypto.randomUUID()}`);
    const engine = new SyncEngine({ storage, api: unusedApi });

    await expect(
      engine.createLocalGroup({
        name: '   ',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', 'Sam'],
        selfParticipantIndex: 0,
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    await expect(
      engine.createLocalGroup({
        name: 'Valid Group',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        participantNames: ['Alex', '   '],
        selfParticipantIndex: 0,
      }),
    ).rejects.toMatchObject({
      name: 'DomainError',
      code: 'invalid_event_payload',
    });

    expect(await storage.listGroups()).toHaveLength(0);
  });
});

describe('ApiError.isEventLimitReached & syncTransitions', () => {
  it('distinguishes 409 group_event_limit_reached from other 409 conflicts', () => {
    const limitErr = new ApiError('http', 409, 'group_event_limit_reached', 'Limit reached');
    const conflictErr = new ApiError('http', 409, 'group_conflict', 'Conflict');
    const notFoundErr = new ApiError('http', 404, 'group_not_found', 'Not found');

    expect(limitErr.isEventLimitReached).toBe(true);
    expect(conflictErr.isEventLimitReached).toBe(false);
    expect(notFoundErr.isEventLimitReached).toBe(false);

    expect(classifySyncApiError(limitErr, { currentStatus: 'active', lastSyncedSeq: 10 })).toEqual({
      action: 'mark_expired',
      runFinalPull: true,
    });

    expect(
      classifySyncApiError(limitErr, { currentStatus: 'local_pending', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'conflict', groupStatus: 'local_pending' });

    expect(
      classifySyncApiError(notFoundErr, { currentStatus: 'active', lastSyncedSeq: 5 }),
    ).toEqual({ action: 'mark_expired', runFinalPull: false });

    expect(
      classifySyncApiError(notFoundErr, { currentStatus: 'active', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'offline_or_error', groupStatus: 'active' });
  });
});

describe('/api/v1/meta limits parsing', () => {
  it('parses valid limits, nulls, missing limits, and invalid values defensively', async () => {
    const cases: Array<{
      body: Record<string, unknown>;
      expected: { groupTtlDays: number | null; groupMaxEvents: number | null };
    }> = [
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 365, groupMaxEvents: 5000 },
        },
        expected: { groupTtlDays: 365, groupMaxEvents: 5000 },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: null, groupMaxEvents: null },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: { protocolVersion: 1, announcement: null },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 0, groupMaxEvents: -10 },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 12.5, groupMaxEvents: '5000' },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
    ];

    for (const tc of cases) {
      const api = new FetchApiClient({
        fetchFn: async () =>
          new Response(JSON.stringify(tc.body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      const storage = await openFsplitStorage(`test-meta-limits-${crypto.randomUUID()}`);
      try {
        const engine = new SyncEngine({ storage, api });
        const meta = await engine.fetchInstanceMeta();
        expect(meta.ok).toBe(true);
        if (meta.ok) {
          expect(meta.limits).toEqual(tc.expected);
        }
      } finally {
        storage.close();
      }
    }

    expect(parseMetaLimits(null)).toEqual({ groupTtlDays: null, groupMaxEvents: null });
    expect(parseMetaLimits({ groupTtlDays: Number.NaN, groupMaxEvents: Infinity })).toEqual({
      groupTtlDays: null,
      groupMaxEvents: null,
    });
  });
});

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
            serverEvents.push({ seq, ...ev });
            return { eventId: ev.eventId, seq };
          });
          return { created: true, groupId, accepted, lastSeq: serverEvents.length };
        },
        async listEvents(_groupId, _token, afterSeq) {
          listCalls += 1;
          const slice = serverEvents.filter((ev) => ev.seq > afterSeq);
          return {
            events: slice,
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: listCalls >= 2,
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
          serverEvents.push({ seq: serverEvents.length + 1, ...remoteEnvelope });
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
            serverEvents.push({ seq, ...ev });
            return { eventId: ev.eventId, seq };
          });
          return { created: true, groupId, accepted, lastSeq: serverEvents.length };
        },
        async listEvents(_groupId, _token, afterSeq) {
          return {
            events: serverEvents.filter((ev) => ev.seq > afterSeq),
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: true,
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
            serverEvents.push({ seq, ...ev });
            return { eventId: ev.eventId, seq };
          });
          return { created: true, groupId, accepted, lastSeq: serverEvents.length };
        },
        async listEvents(_groupId, _token, afterSeq) {
          return {
            events: serverEvents.filter((ev) => ev.seq > afterSeq),
            lastSeq: serverEvents.length,
            hasMore: false,
            limitReached: true,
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
            accepted: events.map((ev, idx) => ({ eventId: ev.eventId, seq: idx + 1 })),
            lastSeq: events.length,
          };
        },
        async listEvents() {
          if (expiredOnServer) {
            throw new ApiError('http', 404, 'group_not_found', 'Expired');
          }
          return { events: [], lastSeq: 3, hasMore: false, limitReached: false };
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
