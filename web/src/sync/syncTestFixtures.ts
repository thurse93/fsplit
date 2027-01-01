import 'fake-indexeddb/auto';
import type { EncryptedEventEnvelope } from '../crypto';
import {
  DEFAULT_PULL_LIMIT,
  MAX_EVENTS_PER_PUSH,
  type MetaLegalResponse,
  type ServerAnnouncement,
  type ServerEventEnvelope,
} from './index';

export let dbCounter = 0;

export function nextDbName(): string {
  dbCounter += 1;
  return `fsplit_test_sync_${Date.now()}_${dbCounter}`;
}

export function mockSeqMark(seq: number): string {
  const bytes = new Uint8Array(16);
  new DataView(bytes.buffer).setUint32(12, seq);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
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

export const SERVER_MAX_BODY_BYTES = 128 * 1024;
const utf8Encoder = new TextEncoder();

/**
 * In-memory simulation of the Go HTTP API matching docs/protocol.md.
 */
export class MockServer {
  readonly groups = new Map<string, MockServerGroup>();
  announcement: ServerAnnouncement | null = null;
  popularCurrencies: readonly string[] = ['USD', 'EUR', 'GBP'];
  legal: MetaLegalResponse | undefined = { privacyUrl: null, legalUrl: null };
  offline = false;
  failNextPushAfterWrite = false;
  requestCount = 0;
  lastActivityAt = 1_800_000_000;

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
          lastActivityAt: this.lastActivityAt,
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
        lastActivityAt: this.lastActivityAt,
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
          lastActivityAt: this.lastActivityAt,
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
          lastActivityAt: this.lastActivityAt,
        });
      }
    }

    return this.errorResponse(404, 'not_found', 'Not found.');
  };

  private appendIdempotent(
    group: MockServerGroup,
    incoming: readonly EncryptedEventEnvelope[],
  ): { eventId: string; seq: number; seqMark: string }[] {
    const accepted: { eventId: string; seq: number; seqMark: string }[] = [];
    for (const ev of incoming) {
      const existing = group.events.find((stored) => stored.eventId === ev.eventId);
      if (existing) {
        accepted.push({
          eventId: existing.eventId,
          seq: existing.seq,
          seqMark: existing.seqMark,
        });
        continue;
      }
      const nextSeq = group.events.length + 1;
      const seqMark = mockSeqMark(nextSeq);
      group.events.push({ ...ev, seq: nextSeq, seqMark });
      accepted.push({ eventId: ev.eventId, seq: nextSeq, seqMark });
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
