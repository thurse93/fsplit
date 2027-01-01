import type { EncryptedEventEnvelope } from '../crypto';
import type { AcceptedServerEvent } from '../storage';

export const MAX_EVENTS_PER_PUSH = 40;
// Stay well below the 128 KiB server request body limit (32 KiB safety headroom).
export const MAX_PUSH_BODY_BYTES = 96 * 1024;
export const DEFAULT_PULL_LIMIT = 200;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export type ApiErrorKind = 'network' | 'timeout' | 'http';

/**
 * Typed error representing network, timeout, or HTTP status failures from the Server API.
 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly code: string;

  constructor(kind: ApiErrorKind, status: number | null, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }

  get isNotFound(): boolean {
    return this.kind === 'http' && this.status === 404;
  }

  get isConflict(): boolean {
    return this.kind === 'http' && this.status === 409;
  }

  get isPayloadTooLarge(): boolean {
    return this.kind === 'http' && this.status === 413;
  }

  get isRetryable(): boolean {
    if (this.kind === 'network' || this.kind === 'timeout') {
      return true;
    }
    return this.status !== null && (this.status >= 500 || this.status === 429);
  }

  get isEventLimitReached(): boolean {
    return this.kind === 'http' && this.status === 409 && this.code === 'group_event_limit_reached';
  }

  get isHistoryConflict(): boolean {
    return this.kind === 'http' && this.status === 409 && this.code === 'history_conflict';
  }
}

export interface ServerEventEnvelope extends EncryptedEventEnvelope {
  readonly seq: number;
  readonly seqMark: string;
}

export interface KnownPosition {
  readonly seq: number;
  readonly seqMark?: string;
}

export interface PositionedAcceptedServerEvent extends AcceptedServerEvent {
  readonly seqMark: string;
}

export interface CreateGroupApiResponse {
  readonly created: boolean;
  readonly groupId: string;
  readonly accepted: readonly PositionedAcceptedServerEvent[];
  readonly lastSeq: number;
  readonly lastActivityAt: number;
  readonly limitReached?: boolean;
}

export interface ListEventsApiResponse {
  readonly events: readonly ServerEventEnvelope[];
  readonly lastSeq: number;
  readonly lastActivityAt: number;
  readonly hasMore: boolean;
  readonly limitReached?: boolean;
}

export interface MetaLimitsResponse {
  readonly groupTtlDays: number | null;
  readonly groupMaxEvents: number | null;
}

export interface AppendEventsApiResponse {
  readonly accepted: readonly PositionedAcceptedServerEvent[];
  readonly lastSeq: number;
  readonly lastActivityAt: number;
  readonly limitReached?: boolean;
}

export interface ServerAnnouncement {
  readonly id: string;
  readonly text: string;
}

export interface MetaLegalResponse {
  readonly privacyUrl: string | null;
  readonly legalUrl: string | null;
}

export interface MetaApiResponse {
  readonly protocolVersion: number;
  readonly announcement: ServerAnnouncement | null;
  readonly popularCurrencies?: readonly string[];
  readonly legal?: MetaLegalResponse;
  readonly limits?: MetaLimitsResponse;
}

export interface FsplitApiClient {
  createGroup(
    groupId: string,
    accessToken: string,
    events: readonly EncryptedEventEnvelope[],
  ): Promise<CreateGroupApiResponse>;
  listEvents(
    groupId: string,
    accessToken: string,
    afterSeq: number,
    limit?: number,
    knownPosition?: KnownPosition,
  ): Promise<ListEventsApiResponse>;
  appendEvents(
    groupId: string,
    accessToken: string,
    events: readonly EncryptedEventEnvelope[],
    knownPosition?: KnownPosition,
  ): Promise<AppendEventsApiResponse>;
  fetchMeta(): Promise<MetaApiResponse>;
}

export interface FetchApiClientOptions {
  readonly fetchFn?: typeof fetch;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function toWireEnvelope(event: EncryptedEventEnvelope): EncryptedEventEnvelope {
  return {
    eventId: event.eventId,
    v: event.v,
    iv: event.iv,
    payload: event.payload,
  };
}

/**
 * Serializes the JSON request body for `POST /api/v1/groups`.
 */
export function serializeCreateGroupBody(
  groupId: string,
  events: readonly EncryptedEventEnvelope[],
): string {
  return JSON.stringify({ groupId, events: events.map(toWireEnvelope) });
}

/**
 * Serializes the JSON request body for `POST /api/v1/groups/{groupId}/events`.
 */
export function serializeAppendEventsBody(
  events: readonly EncryptedEventEnvelope[],
  knownPosition: KnownPosition = { seq: 0 },
): string {
  return JSON.stringify({ events: events.map(toWireEnvelope), knownPosition });
}

/**
 * Measures the exact serialized UTF-8 byte size of a push request body.
 * Pass `groupId` for `createGroup` payloads or omit it for `appendEvents` payloads.
 */
export function measurePushBodyBytes(
  events: readonly EncryptedEventEnvelope[],
  groupId?: string,
  knownPosition: KnownPosition = { seq: 0 },
): number {
  const body =
    groupId !== undefined
      ? serializeCreateGroupBody(groupId, events)
      : serializeAppendEventsBody(events, knownPosition);
  return utf8ByteLength(body);
}

/**
 * Selects the longest prefix of events that fits within both the event-count cap
 * and the serialized UTF-8 JSON body byte budget. Always returns at least one event
 * when `events` is non-empty so batching cannot stall on a single large event.
 */
export function selectPushEventBatch<T extends EncryptedEventEnvelope>(
  events: readonly T[],
  maxEvents: number = MAX_EVENTS_PER_PUSH,
  maxBodyBytes: number = MAX_PUSH_BODY_BYTES,
  groupId?: string,
  knownPosition: KnownPosition = { seq: 0 },
): T[] {
  if (events.length === 0) {
    return [];
  }

  const eventCap = Math.max(1, Math.floor(maxEvents));
  const limit = Math.min(events.length, eventCap);
  const baseBytes = measurePushBodyBytes([], groupId, knownPosition);

  const batch: T[] = [];
  let currentBytes = baseBytes;

  for (let i = 0; i < limit; i += 1) {
    const event = events[i];
    if (!event) continue;

    const itemBytes = utf8ByteLength(JSON.stringify(toWireEnvelope(event)));
    const nextBytes = currentBytes + (batch.length > 0 ? 1 : 0) + itemBytes;

    // Always include at least one event so a single oversized item cannot stall batching.
    if (batch.length > 0 && nextBytes > maxBodyBytes) {
      break;
    }

    batch.push(event);
    currentBytes = nextBytes;
  }

  return batch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePositiveIntOrNull(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  return null;
}

export function parseMetaLimits(raw: unknown): MetaLimitsResponse {
  if (!isRecord(raw)) {
    return { groupTtlDays: null, groupMaxEvents: null };
  }
  return {
    groupTtlDays: parsePositiveIntOrNull(raw.groupTtlDays),
    groupMaxEvents: parsePositiveIntOrNull(raw.groupMaxEvents),
  };
}

function parseMetaLegal(raw: unknown): MetaLegalResponse {
  if (!isRecord(raw)) {
    return { privacyUrl: null, legalUrl: null };
  }
  return {
    privacyUrl: typeof raw.privacyUrl === 'string' ? raw.privacyUrl : null,
    legalUrl: typeof raw.legalUrl === 'string' ? raw.legalUrl : null,
  };
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  let code = `http_${response.status}`;
  let message = response.statusText || `HTTP ${response.status}`;

  try {
    const body: unknown = await response.json();
    if (isRecord(body) && isRecord(body.error)) {
      if (typeof body.error.code === 'string' && body.error.code.length > 0) {
        code = body.error.code;
      }
      if (typeof body.error.message === 'string' && body.error.message.length > 0) {
        message = body.error.message;
      }
    }
  } catch {
    // Ignore non-JSON error bodies and keep HTTP status fallback.
  }

  return new ApiError('http', response.status, code, message);
}

/**
 * Same-origin HTTP client for the fsplit v1 Server API.
 */
export class FetchApiClient implements FsplitApiClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: FetchApiClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw await parseErrorResponse(response);
      }

      return response;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ApiError('timeout', null, 'timeout', 'Request timed out.');
      }
      const message = error instanceof Error ? error.message : 'Network request failed.';
      throw new ApiError('network', null, 'network_error', message);
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  async createGroup(
    groupId: string,
    accessToken: string,
    events: readonly EncryptedEventEnvelope[],
  ): Promise<CreateGroupApiResponse> {
    const response = await this.request('/api/v1/groups', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: serializeCreateGroupBody(groupId, events),
    });

    const data = (await response.json()) as {
      groupId: string;
      accepted: PositionedAcceptedServerEvent[];
      lastSeq: number;
      lastActivityAt: number;
      limitReached?: boolean;
    };

    return {
      created: response.status === 201,
      groupId: data.groupId,
      accepted: data.accepted,
      lastSeq: data.lastSeq,
      lastActivityAt: data.lastActivityAt,
      limitReached: data.limitReached,
    };
  }

  async listEvents(
    groupId: string,
    accessToken: string,
    afterSeq: number,
    limit: number = DEFAULT_PULL_LIMIT,
    knownPosition: KnownPosition = { seq: 0 },
  ): Promise<ListEventsApiResponse> {
    const encodedId = encodeURIComponent(groupId);
    const knownSeqMark =
      knownPosition.seq > 0 && knownPosition.seqMark
        ? `&knownSeqMark=${encodeURIComponent(knownPosition.seqMark)}`
        : '';
    const response = await this.request(
      `/api/v1/groups/${encodedId}/events?after=${afterSeq}&limit=${limit}&knownSeq=${knownPosition.seq}${knownSeqMark}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    return (await response.json()) as ListEventsApiResponse;
  }

  async appendEvents(
    groupId: string,
    accessToken: string,
    events: readonly EncryptedEventEnvelope[],
    knownPosition: KnownPosition = { seq: 0 },
  ): Promise<AppendEventsApiResponse> {
    const encodedId = encodeURIComponent(groupId);
    const response = await this.request(`/api/v1/groups/${encodedId}/events`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: serializeAppendEventsBody(events, knownPosition),
    });

    return (await response.json()) as AppendEventsApiResponse;
  }

  async fetchMeta(): Promise<MetaApiResponse> {
    const response = await this.request('/api/v1/meta', {
      method: 'GET',
    });

    const data = (await response.json()) as Partial<MetaApiResponse>;
    return {
      protocolVersion: data.protocolVersion ?? 1,
      announcement: data.announcement ?? null,
      popularCurrencies: data.popularCurrencies,
      legal: parseMetaLegal(data.legal),
      limits: parseMetaLimits(data.limits),
    };
  }
}
