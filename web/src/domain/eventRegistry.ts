import {
  DomainError,
  type DomainEventByType,
  type DomainEventDataByType,
  type DomainEventPayload,
  type DomainEventType,
  type Participant,
  type ProjectedEntry,
} from './types';
import {
  parseEntry,
  parseEntryDeleteData,
  parseGroupInitData,
  parseGroupMetaUpdateData,
  parseParticipantDeleteData,
  parseParticipantUpsertData,
} from './validation';

export interface GroupProjectionAccumulator {
  initialized: boolean;
  name: string;
  currencyCode: string;
  minorUnitDigits: number;
  createdAt: string;
  readonly participantsById: Map<string, Participant>;
  readonly entriesById: Map<string, ProjectedEntry>;
}

export interface EventApplyContext {
  readonly seq: number | null;
  readonly orderIndex: number;
}

export interface CachedGroupMetadataPatch {
  readonly cachedName?: string;
  readonly cachedCurrency?: string;
}

export interface DomainEventHandler<T extends DomainEventType> {
  readonly parse: (rawData: unknown) => DomainEventByType<T> | null;
  readonly apply: (
    state: GroupProjectionAccumulator,
    data: DomainEventDataByType<T>,
    context: EventApplyContext,
  ) => void;
  readonly parseAndApply: (
    state: GroupProjectionAccumulator,
    rawData: unknown,
    context: EventApplyContext,
  ) => boolean;
  readonly extractMetadataPatch: (
    data: DomainEventDataByType<T>,
  ) => CachedGroupMetadataPatch | null;
  readonly parseMetadataPatch: (rawData: unknown) => CachedGroupMetadataPatch | null;
}

/**
 * Exhaustive registry mapping every DomainEventPayload type to its parser, reducer handler,
 * and optional cached group metadata extractor.
 * Adding a new event type to DomainEventPayload without registering it here is a compile error.
 */
export type DomainEventRegistry = {
  readonly [K in DomainEventType]: DomainEventHandler<K>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createEventHandler<T extends DomainEventType>(
  parseData: (rawData: unknown) => DomainEventDataByType<T> | null,
  toEvent: (data: DomainEventDataByType<T>) => DomainEventByType<T>,
  apply: (
    state: GroupProjectionAccumulator,
    data: DomainEventDataByType<T>,
    context: EventApplyContext,
  ) => void,
  extractMetadataPatch?: (data: DomainEventDataByType<T>) => CachedGroupMetadataPatch | null,
): DomainEventHandler<T> {
  const resolveMetadataPatch = extractMetadataPatch ?? (() => null);

  return {
    parse(rawData) {
      const data = parseData(rawData);
      return data === null ? null : toEvent(data);
    },
    apply,
    parseAndApply(state, rawData, context) {
      const data = parseData(rawData);
      if (data === null) {
        return false;
      }
      apply(state, data, context);
      return true;
    },
    extractMetadataPatch: resolveMetadataPatch,
    parseMetadataPatch(rawData) {
      if (!extractMetadataPatch) {
        return null;
      }
      const data = parseData(rawData);
      return data === null ? null : extractMetadataPatch(data);
    },
  };
}

export const DOMAIN_EVENT_REGISTRY: DomainEventRegistry = {
  'group.init': createEventHandler<'group.init'>(
    parseGroupInitData,
    (data) => ({ type: 'group.init', data }),
    (state, data) => {
      // Group currency and minorUnitDigits are immutable after initial creation.
      if (state.initialized) return;
      state.initialized = true;
      state.name = data.name;
      state.currencyCode = data.currencyCode;
      state.minorUnitDigits = data.minorUnitDigits;
      state.createdAt = data.createdAt;
    },
    (data) => ({
      cachedName: data.name,
      cachedCurrency: data.currencyCode,
    }),
  ),

  'group.meta.update': createEventHandler<'group.meta.update'>(
    parseGroupMetaUpdateData,
    (data) => ({ type: 'group.meta.update', data }),
    (state, data) => {
      state.name = data.name;
    },
    (data) => ({
      cachedName: data.name,
    }),
  ),

  'participant.upsert': createEventHandler<'participant.upsert'>(
    parseParticipantUpsertData,
    (data) => ({ type: 'participant.upsert', data }),
    (state, data) => {
      state.participantsById.set(data.participantId, {
        participantId: data.participantId,
        name: data.name,
        deleted: false,
      });
    },
  ),

  'participant.delete': createEventHandler<'participant.delete'>(
    parseParticipantDeleteData,
    (data) => ({ type: 'participant.delete', data }),
    (state, data) => {
      const existing = state.participantsById.get(data.participantId);
      if (existing) {
        state.participantsById.set(data.participantId, {
          participantId: existing.participantId,
          name: existing.name,
          deleted: true,
        });
      }
    },
  ),

  'entry.upsert': createEventHandler<'entry.upsert'>(
    parseEntry,
    (data) => ({ type: 'entry.upsert', data }),
    (state, data, context) => {
      state.entriesById.set(data.entryId, {
        ...data,
        lastSeq: context.seq,
        orderIndex: context.orderIndex,
      });
    },
  ),

  'entry.delete': createEventHandler<'entry.delete'>(
    parseEntryDeleteData,
    (data) => ({ type: 'entry.delete', data }),
    (state, data) => {
      state.entriesById.delete(data.entryId);
    },
  ),
};

export function isKnownDomainEventType(value: unknown): value is DomainEventType {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(DOMAIN_EVENT_REGISTRY, value)
  );
}

/**
 * Validates and normalizes an untrusted event payload against the central v1 event registry.
 * Returns null for unknown event types or malformed payloads (forward compatibility).
 * Extra unknown fields on the payload or data object are safely ignored.
 */
export function parseDomainEventPayload(raw: unknown): DomainEventPayload | null {
  if (!isRecord(raw) || !isKnownDomainEventType(raw.type)) {
    return null;
  }

  return DOMAIN_EVENT_REGISTRY[raw.type].parse(raw.data);
}

/**
 * Validates and normalizes a domain event payload against the central v1 event registry,
 * throwing DomainError('invalid_event_payload') on unknown types or malformed data.
 */
export function validateDomainEventPayload(raw: unknown): DomainEventPayload {
  const parsed = parseDomainEventPayload(raw);
  if (parsed === null) {
    const typeLabel = isRecord(raw) && typeof raw.type === 'string' ? raw.type : 'unknown';
    throw new DomainError(
      'invalid_event_payload',
      `Invalid domain event payload for type "${typeLabel}".`,
    );
  }
  return parsed;
}

/**
 * Extracts normalized cached group metadata updates (cachedName / cachedCurrency)
 * from a domain event payload via the central event registry.
 * Returns null for events that do not update group metadata or for invalid payloads.
 */
export function extractGroupMetadataPatch(rawPayload: unknown): CachedGroupMetadataPatch | null {
  if (!isRecord(rawPayload) || !isKnownDomainEventType(rawPayload.type)) {
    return null;
  }

  return DOMAIN_EVENT_REGISTRY[rawPayload.type].parseMetadataPatch(rawPayload.data);
}

/**
 * Creates a clean mutable projection accumulator before folding domain events.
 */
export function createInitialGroupProjection(): GroupProjectionAccumulator {
  return {
    initialized: false,
    name: '',
    currencyCode: '',
    minorUnitDigits: 2,
    createdAt: '',
    participantsById: new Map<string, Participant>(),
    entriesById: new Map<string, ProjectedEntry>(),
  };
}

/**
 * Parses and applies a raw domain event payload via the central event registry.
 * Silently ignores unknown event types and malformed payloads (forward compatibility).
 */
export function applyRawDomainEvent(
  state: GroupProjectionAccumulator,
  rawPayload: unknown,
  context: EventApplyContext,
): boolean {
  if (!isRecord(rawPayload) || !isKnownDomainEventType(rawPayload.type)) {
    return false;
  }

  return DOMAIN_EVENT_REGISTRY[rawPayload.type].parseAndApply(state, rawPayload.data, context);
}
