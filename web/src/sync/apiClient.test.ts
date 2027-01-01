import { describe, expect, it } from 'vitest';
import type { EncryptedEventEnvelope } from '../crypto';
import {
  ApiError,
  FetchApiClient,
  measurePushBodyBytes,
  selectPushEventBatch,
  serializeAppendEventsBody,
} from './apiClient';

const knownPosition = {
  seq: 12,
  seqMark: 'AQEBAQEBAQEBAQEBAQEBAQ',
} as const;

const event = (eventId: string): EncryptedEventEnvelope => ({
  eventId,
  v: 1,
  iv: 'AAAAAAAAAAAAAAAA',
  payload: 'AAAAAAAAAAAAAAAAAAAAAA',
});

describe('FetchApiClient sequence marks', () => {
  it('includes the known position in append bodies and push-size accounting', () => {
    const events = [event('event-1'), event('event-2')];
    const body = serializeAppendEventsBody(events, knownPosition);
    expect(JSON.parse(body)).toEqual({ events, knownPosition });
    expect(measurePushBodyBytes(events, undefined, knownPosition)).toBe(
      new TextEncoder().encode(body).byteLength,
    );

    const oneEventBodySize = measurePushBodyBytes(events.slice(0, 1), undefined, knownPosition);
    expect(selectPushEventBatch(events, 40, oneEventBodySize, undefined, knownPosition)).toEqual([
      events[0],
    ]);
  });

  it('sends the known position on pull and push requests', async () => {
    const requests: { url: string; body: string | null }[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      return new Response(
        JSON.stringify({
          events: [],
          accepted: [],
          lastSeq: 12,
          lastActivityAt: 1_800_000_000,
          hasMore: false,
          limitReached: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const api = new FetchApiClient({ fetchFn, baseUrl: 'https://fsplit.test' });

    await api.listEvents('group-id', 'token', 8, 200, knownPosition);
    const appendResponse = await api.appendEvents(
      'group-id',
      'token',
      [event('event-3')],
      knownPosition,
    );

    expect(requests[0]?.url).toContain('knownSeq=12&knownSeqMark=AQEBAQEBAQEBAQEBAQEBAQ');
    expect(JSON.parse(requests[1]?.body ?? '{}')).toMatchObject({ knownPosition });
    expect(appendResponse.limitReached).toBe(true);
  });

  it('distinguishes a server history conflict from other HTTP conflicts', () => {
    const conflict = new ApiError('http', 409, 'history_conflict', 'History changed');
    const otherConflict = new ApiError('http', 409, 'group_conflict', 'Group exists');

    expect(conflict.isHistoryConflict).toBe(true);
    expect(otherConflict.isHistoryConflict).toBe(false);
  });
});
