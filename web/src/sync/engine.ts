import {
  CryptoError,
  decryptEvent,
  deriveGroupKeys,
  encryptEvent,
  generateGroupSecret,
  type EncryptedEventEnvelope,
  type GroupKeys,
} from '../crypto';
import {
  applyConfirmedEventsToProjection,
  createInitialProjectionSnapshot,
  DomainError,
  extractGroupMetadataPatch,
  finalizeGroupProjection,
  isValidGroupProjectionSnapshot,
  MAX_ACTIVE_PARTICIPANTS,
  projectGroupState,
  validateDomainEventPayload,
  type CachedGroupMetadataPatch,
  type ConfirmedDomainEvent,
  type DomainEventPayload,
  type GroupProjectionSnapshot,
  type GroupState,
  type PendingDomainEvent,
} from '../domain';
import {
  StorageError,
  type FsplitStorage,
  type GroupMetadataPatch,
  type GroupRecord,
  type StoredConfirmedEvent,
  type StoredGroupProjection,
  type StoredOutboxEvent,
} from '../storage';
import {
  ApiError,
  DEFAULT_PULL_LIMIT,
  MAX_EVENTS_PER_PUSH,
  MAX_PUSH_BODY_BYTES,
  measurePushBodyBytes,
  parseMetaLimits,
  selectPushEventBatch,
  type FsplitApiClient,
  type MetaApiResponse,
} from './apiClient';
import { parseAnnouncementText, type AnnouncementToken } from './announcement';
import { parseSafeHttpUrl } from './safeUrl';
import { normalizePopularCurrencyCodes, serializePopularCurrencies } from './popularCurrencies';
import { classifySyncApiError, type SyncableGroupStatus } from './syncTransitions';

export const MIN_INITIAL_PARTICIPANTS = 2;

const DECRYPT_CHUNK_SIZE = 64;

export interface CreateLocalGroupInput {
  readonly name: string;
  readonly currencyCode: string;
  readonly minorUnitDigits: number;
  readonly participantNames: readonly string[];
  readonly selfParticipantIndex: number;
  readonly now?: Date;
}

export interface LoadedGroup {
  readonly group: GroupRecord;
  readonly state: GroupState;
  readonly pendingCount: number;
  readonly skippedCorruptCount: number;
}

export interface CreatedLocalGroup extends LoadedGroup {
  readonly keys: GroupKeys;
}

export type OpenGroupFromSecretResult =
  | {
      readonly status: 'existing';
      readonly group: GroupRecord;
      readonly keys: GroupKeys;
    }
  | {
      readonly status: 'opened';
      readonly group: GroupRecord;
      readonly state: GroupState;
      readonly keys: GroupKeys;
      readonly skippedCorruptCount: number;
    }
  | {
      readonly status: 'not_found';
      readonly groupId: string;
    }
  | {
      readonly status: 'offline_or_error';
      readonly groupId: string;
      readonly error: ApiError;
    }
  | {
      readonly status: 'corrupted';
      readonly groupId: string;
      readonly error: unknown;
    };

export type SyncOutcome =
  | {
      readonly status: 'synced';
      readonly groupStatus: 'active';
      readonly pulledCount: number;
      readonly pushedCount: number;
      readonly lastSyncedSeq: number;
      /** Count of server events skipped during pull because decryption or validation failed (present when > 0). */
      readonly skippedCorruptCount?: number;
    }
  | {
      readonly status: 'expired';
      readonly groupStatus: 'expired';
    }
  | {
      readonly status: 'offline_or_error';
      readonly groupStatus: 'local_pending' | 'active';
      readonly pendingCount: number;
      readonly error: ApiError;
    }
  | {
      readonly status: 'conflict';
      readonly groupStatus: 'local_pending';
      readonly pendingCount: number;
      readonly error: ApiError;
    };

export interface ActiveAnnouncement {
  readonly id: string;
  readonly text: string;
  readonly tokens: readonly AnnouncementToken[];
}

export interface InstanceLegalLinks {
  readonly privacyUrl: string | null;
  readonly imprintUrl: string | null;
}

export interface InstanceLimits {
  readonly groupTtlDays: number | null;
  readonly groupMaxEvents: number | null;
}

export type InstanceMetaResult =
  | {
      readonly ok: true;
      readonly announcement: ActiveAnnouncement | null;
      readonly popularCurrencies: readonly string[] | undefined;
      readonly legal: InstanceLegalLinks;
      readonly limits: InstanceLimits;
    }
  | {
      readonly ok: false;
    };

export interface SyncEngineOptions {
  readonly storage: FsplitStorage;
  readonly api: FsplitApiClient;
  readonly generateId?: () => string;
  readonly now?: () => number;
  readonly pullLimit?: number;
  readonly pushBatchSize?: number;
  readonly pushMaxBodyBytes?: number;
}

interface CachedGroupProjection {
  readonly secret: string;
  readonly snapshot: GroupProjectionSnapshot;
}

type DecryptedBatchItem<T> =
  | { readonly status: 'valid'; readonly item: T; readonly payload: unknown }
  | { readonly status: 'unsupported_version'; readonly item: T }
  | { readonly status: 'corrupt'; readonly item: T; readonly error: unknown };

interface PullAllResult {
  readonly pulledCount: number;
  readonly lastSyncedSeq: number;
  readonly skippedCorruptCount: number;
  readonly metadataPatch: CachedGroupMetadataPatch | null;
  readonly metadataPatchSeq: number;
  readonly hasSeenInit: boolean;
  readonly limitReached: boolean;
}

interface CreatePhaseResult {
  readonly emptyOutbox: boolean;
  readonly lastSyncedSeq: number;
  readonly hasSeenInit: boolean;
  readonly pushedCount: number;
  readonly highestPushedSeq: number;
  readonly needsPostPull: boolean;
  readonly effectiveMaxBodyBytes: number;
}

interface PushDrainPhaseResult {
  readonly lastSyncedSeq: number;
  readonly hasSeenInit: boolean;
  readonly pushedCount: number;
  readonly highestPushedSeq: number;
  readonly needsPostPull: boolean;
  readonly effectiveMaxBodyBytes: number;
}

function mergeMetadataPatch(
  current: CachedGroupMetadataPatch | null,
  incoming: CachedGroupMetadataPatch | null,
): CachedGroupMetadataPatch | null {
  if (!incoming) {
    return current;
  }
  return current ? { ...current, ...incoming } : { ...incoming };
}

function toWireEnvelope(event: StoredOutboxEvent): EncryptedEventEnvelope {
  return {
    eventId: event.eventId,
    v: event.v,
    iv: event.iv,
    payload: event.payload,
  };
}

function toDomainProjectionSnapshot(stored: StoredGroupProjection): GroupProjectionSnapshot {
  return {
    projectionVersion: stored.projectionVersion,
    projectedSeq: stored.projectedSeq,
    nextOrderIndex: stored.nextOrderIndex,
    initialized: stored.initialized,
    name: stored.name,
    currencyCode: stored.currencyCode,
    minorUnitDigits: stored.minorUnitDigits,
    createdAt: stored.createdAt,
    participants: stored.participants,
    entries: stored.entries,
  };
}

function isGroupInitPayload(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    (raw as { readonly type?: unknown }).type === 'group.init'
  );
}

/**
 * Coordinates client cryptography, domain projection, local IndexedDB persistence,
 * and synchronization with the zero-knowledge server across all four group lifecycle states.
 */
export class SyncEngine {
  private readonly storage: FsplitStorage;
  private readonly api: FsplitApiClient;
  private readonly generateId: () => string;
  private readonly now: () => number;
  private readonly pullLimit: number;
  private readonly pushBatchSize: number;
  private readonly pushMaxBodyBytes: number;

  private readonly keysCache = new Map<string, GroupKeys>();
  private readonly projectionCache = new Map<string, CachedGroupProjection>();
  private readonly inFlightSyncs = new Map<string, Promise<SyncOutcome>>();
  private readonly pendingReruns = new Set<string>();

  constructor(options: SyncEngineOptions) {
    this.storage = options.storage;
    this.api = options.api;
    this.generateId = options.generateId ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => Date.now());
    this.pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
    this.pushBatchSize = options.pushBatchSize ?? MAX_EVENTS_PER_PUSH;
    this.pushMaxBodyBytes = options.pushMaxBodyBytes ?? MAX_PUSH_BODY_BYTES;
  }

  private async getKeysForSecret(secret: string): Promise<GroupKeys> {
    const derived = await deriveGroupKeys(secret);
    this.keysCache.set(derived.groupId, derived);
    return derived;
  }

  private async getKeysForGroup(group: GroupRecord): Promise<GroupKeys> {
    const cached = this.keysCache.get(group.groupId);
    if (cached && cached.secret === group.secret) {
      return cached;
    }
    return this.getKeysForSecret(group.secret);
  }

  private async decryptBatchInChunks<T extends EncryptedEventEnvelope>(
    keys: GroupKeys,
    items: readonly T[],
  ): Promise<DecryptedBatchItem<T>[]> {
    const results: DecryptedBatchItem<T>[] = [];

    for (let offset = 0; offset < items.length; offset += DECRYPT_CHUNK_SIZE) {
      const chunk = items.slice(offset, offset + DECRYPT_CHUNK_SIZE);
      const settled = await Promise.all(
        chunk.map(async (item): Promise<DecryptedBatchItem<T>> => {
          try {
            const payload = await decryptEvent(keys, item);
            return { status: 'valid', item, payload };
          } catch (error) {
            if (error instanceof CryptoError && error.code === 'unsupported_version') {
              return { status: 'unsupported_version', item };
            }
            return { status: 'corrupt', item, error };
          }
        }),
      );
      results.push(...settled);
    }

    return results;
  }

  private async decryptConfirmed(
    keys: GroupKeys,
    stored: readonly StoredConfirmedEvent[],
  ): Promise<{ readonly events: ConfirmedDomainEvent[]; readonly skippedCorruptCount: number }> {
    if (stored.length === 0) {
      return { events: [], skippedCorruptCount: 0 };
    }

    const settled = await this.decryptBatchInChunks(keys, stored);
    const events: ConfirmedDomainEvent[] = [];
    let skippedCorruptCount = 0;

    for (const outcome of settled) {
      if (outcome.status === 'valid') {
        events.push({
          seq: outcome.item.seq,
          eventId: outcome.item.eventId,
          payload: outcome.payload,
        });
      } else if (outcome.status === 'corrupt') {
        // Defensive fallback: skip corrupted local entries so the group remains openable.
        skippedCorruptCount += 1;
      }
      // Forward compatibility: skip unsupported_version envelopes silently.
    }

    return { events, skippedCorruptCount };
  }

  private async decryptOutbox(
    keys: GroupKeys,
    stored: readonly StoredOutboxEvent[],
  ): Promise<PendingDomainEvent[]> {
    const result: PendingDomainEvent[] = [];
    for (const ev of stored) {
      try {
        const payload = await decryptEvent(keys, ev);
        result.push({ localOrder: ev.localOrder, eventId: ev.eventId, payload });
      } catch (error) {
        if (error instanceof CryptoError && error.code === 'unsupported_version') {
          continue;
        }
        throw error;
      }
    }
    return result;
  }

  /**
   * Creates a new group completely offline in state `local_pending`, queues
   * `group.init` plus initial `participant.upsert` events into the local outbox,
   * and binds the creator's local `selfParticipantId`.
   */
  async createLocalGroup(input: CreateLocalGroupInput): Promise<CreatedLocalGroup> {
    const createdDate = input.now ?? new Date(this.now());

    // Validate and normalize group.init via the central event registry first.
    const initPayload = validateDomainEventPayload({
      type: 'group.init',
      data: {
        name: input.name,
        currencyCode: input.currencyCode,
        minorUnitDigits: input.minorUnitDigits,
        createdAt: createdDate.toISOString(),
      },
    });
    if (initPayload.type !== 'group.init') {
      throw new DomainError('invalid_event_payload', 'Invalid group initialization data.');
    }

    if (
      input.participantNames.length < MIN_INITIAL_PARTICIPANTS ||
      input.participantNames.length > MAX_ACTIVE_PARTICIPANTS
    ) {
      throw new Error(
        `Initial participant count must be between ${MIN_INITIAL_PARTICIPANTS} and ${MAX_ACTIVE_PARTICIPANTS}.`,
      );
    }

    if (
      !Number.isInteger(input.selfParticipantIndex) ||
      input.selfParticipantIndex < 0 ||
      input.selfParticipantIndex >= input.participantNames.length
    ) {
      throw new Error('selfParticipantIndex must reference a valid initial participant.');
    }

    const participantPayloads: DomainEventPayload[] = [];
    let selfParticipantId: string | undefined;

    for (let i = 0; i < input.participantNames.length; i += 1) {
      const participantPayload = validateDomainEventPayload({
        type: 'participant.upsert',
        data: {
          participantId: this.generateId(),
          name: input.participantNames[i],
        },
      });
      if (participantPayload.type !== 'participant.upsert') {
        throw new DomainError('invalid_event_payload', 'Invalid participant name.');
      }
      if (i === input.selfParticipantIndex) {
        selfParticipantId = participantPayload.data.participantId;
      }
      participantPayloads.push(participantPayload);
    }

    if (!selfParticipantId) {
      throw new Error('selfParticipantIndex must reference a valid initial participant.');
    }

    const payloads: DomainEventPayload[] = [initPayload, ...participantPayloads];

    const secret = generateGroupSecret();
    const keys = await this.getKeysForSecret(secret);

    const envelopes: EncryptedEventEnvelope[] = [];
    const pendingDomainEvents: PendingDomainEvent[] = [];

    for (let i = 0; i < payloads.length; i += 1) {
      const payload = payloads[i];
      if (!payload) continue;
      const eventId = this.generateId();
      const envelope = await encryptEvent(keys, eventId, payload);
      envelopes.push(envelope);
      pendingDomainEvents.push({
        localOrder: i + 1,
        eventId,
        payload,
      });
    }

    const initialMetadata = extractGroupMetadataPatch(initPayload);
    const record: GroupRecord = {
      groupId: keys.groupId,
      secret,
      status: 'local_pending',
      lastSyncedSeq: 0,
      lastActivityAt: null,
      cachedName: initialMetadata?.cachedName ?? initPayload.data.name,
      cachedCurrency: initialMetadata?.cachedCurrency ?? initPayload.data.currencyCode,
      lastOpenedAt: createdDate.getTime(),
      selfParticipantId,
    };

    await this.storage.createLocalGroup(record, envelopes);
    this.projectionCache.delete(keys.groupId);
    const state = projectGroupState([], pendingDomainEvents);

    return {
      group: record,
      keys,
      state,
      pendingCount: envelopes.length,
      skippedCorruptCount: 0,
    };
  }

  /**
   * Validates, normalizes, encrypts, and appends one or more domain events to a group's
   * local outbox. Fails fast before opening any IndexedDB transaction if any payload is
   * invalid, and rejects writes to missing or expired groups.
   */
  async enqueueGroupEvents(
    groupId: string,
    payloads: readonly DomainEventPayload[],
  ): Promise<StoredOutboxEvent[]> {
    // Validate and normalize every payload up front before opening IndexedDB or encrypting.
    const normalizedPayloads = payloads.map((payload) => validateDomainEventPayload(payload));

    const group = await this.storage.getGroup(groupId);
    if (!group) {
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }
    if (group.status === 'expired') {
      throw new StorageError('group_expired', `Group ${groupId} is expired and read-only`);
    }

    const keys = await this.getKeysForGroup(group);

    // Encrypt all normalized payloads before opening the IndexedDB write transaction.
    const envelopes: EncryptedEventEnvelope[] = [];
    let metadataPatch: CachedGroupMetadataPatch | undefined;

    for (const payload of normalizedPayloads) {
      const eventId = this.generateId();
      const envelope = await encryptEvent(keys, eventId, payload);
      envelopes.push(envelope);

      const patch = extractGroupMetadataPatch(payload);
      if (patch) {
        metadataPatch = { ...metadataPatch, ...patch };
      }
    }

    return this.storage.enqueueOutboxEvents(groupId, envelopes, metadataPatch);
  }

  async enqueueGroupEvent(
    groupId: string,
    payload: DomainEventPayload,
  ): Promise<StoredOutboxEvent> {
    const stored = await this.enqueueGroupEvents(groupId, [payload]);
    const first = stored[0];
    if (!first) {
      throw new Error('Failed to enqueue event.');
    }
    return first;
  }

  /**
   * Incrementally loads and projects group state using the in-memory and IndexedDB
   * confirmed projection snapshot, decrypting only confirmed delta events with
   * `seq > projectedSeq` plus local outbox events. Automatically rebuilds from
   * `events` when a snapshot is missing, outdated, or inconsistent.
   */
  async loadGroupState(groupId: string): Promise<LoadedGroup | undefined> {
    const group = await this.storage.getGroup(groupId);
    if (!group) {
      this.projectionCache.delete(groupId);
      this.keysCache.delete(groupId);
      return undefined;
    }

    const keys = await this.getKeysForGroup(group);

    let baseSnapshot: GroupProjectionSnapshot = createInitialProjectionSnapshot();
    let needsRebuild = false;
    let cacheWarm = false;

    if (group.lastSyncedSeq > 0) {
      const memCached = this.projectionCache.get(groupId);
      if (
        memCached &&
        memCached.secret === group.secret &&
        isValidGroupProjectionSnapshot(memCached.snapshot) &&
        memCached.snapshot.projectedSeq <= group.lastSyncedSeq
      ) {
        baseSnapshot = memCached.snapshot;
        cacheWarm = true;
      } else {
        this.projectionCache.delete(groupId);
        const storedProjection = await this.storage.getProjection(groupId);
        if (
          storedProjection &&
          storedProjection.groupId === groupId &&
          isValidGroupProjectionSnapshot(storedProjection) &&
          storedProjection.projectedSeq <= group.lastSyncedSeq
        ) {
          baseSnapshot = toDomainProjectionSnapshot(storedProjection);
        } else {
          needsRebuild = true;
        }
      }
    } else {
      this.projectionCache.delete(groupId);
    }

    const [confirmedDeltaStored, outboxStored] = await Promise.all([
      needsRebuild
        ? this.storage.listConfirmedEvents(groupId)
        : this.storage.listConfirmedEventsAfter(groupId, baseSnapshot.projectedSeq),
      this.storage.listOutboxEvents(groupId),
    ]);

    const [confirmedResult, pending] = await Promise.all([
      this.decryptConfirmed(keys, confirmedDeltaStored),
      this.decryptOutbox(keys, outboxStored),
    ]);

    // Never bake events beyond `group.lastSyncedSeq` into the persisted snapshot so an
    // interrupted push+postPull gap can still be filled cleanly in canonical seq order.
    const contiguousDelta: ConfirmedDomainEvent[] = [];
    const beyondSyncedDelta: ConfirmedDomainEvent[] = [];
    for (const ev of confirmedResult.events) {
      if (ev.seq <= group.lastSyncedSeq) {
        contiguousDelta.push(ev);
      } else {
        beyondSyncedDelta.push(ev);
      }
    }

    let confirmedSnapshot = baseSnapshot;
    if (group.lastSyncedSeq > 0) {
      const shouldUpdateSnapshot =
        needsRebuild ||
        contiguousDelta.length > 0 ||
        baseSnapshot.projectedSeq < group.lastSyncedSeq;

      if (shouldUpdateSnapshot) {
        confirmedSnapshot = applyConfirmedEventsToProjection(
          baseSnapshot,
          contiguousDelta,
          group.lastSyncedSeq,
        );
        await this.storage.putProjection({
          groupId,
          ...confirmedSnapshot,
        });
        this.projectionCache.set(groupId, {
          secret: group.secret,
          snapshot: confirmedSnapshot,
        });
      } else if (!cacheWarm) {
        this.projectionCache.set(groupId, {
          secret: group.secret,
          snapshot: confirmedSnapshot,
        });
      }
    }

    const effectiveBase =
      beyondSyncedDelta.length > 0
        ? applyConfirmedEventsToProjection(confirmedSnapshot, beyondSyncedDelta)
        : confirmedSnapshot;

    const state = finalizeGroupProjection(effectiveBase, pending);
    return {
      group,
      state,
      pendingCount: outboxStored.length,
      skippedCorruptCount: confirmedResult.skippedCorruptCount,
    };
  }

  /**
   * Resolves a shared group link secret:
   * - If already stored locally, updates lastOpenedAt and returns immediately.
   * - Otherwise pulls from the server, validates and decrypts events in chunks before
   *   persistence, skips individual corrupt follow-up events while advancing lastSyncedSeq,
   *   and rejects with `corrupted` (without persisting) if no valid group.init can be decrypted.
   * - If the final pulled page reports `limitReached: true`, stores the opened group directly
   *   in the read-only `expired` status.
   */
  async openGroupFromSecret(secret: string): Promise<OpenGroupFromSecretResult> {
    const keys = await this.getKeysForSecret(secret);
    const existing = await this.storage.getGroup(keys.groupId);

    if (existing) {
      const updated =
        (await this.storage.updateGroup(keys.groupId, { lastOpenedAt: this.now() })) ?? existing;
      return {
        status: 'existing',
        group: updated,
        keys,
      };
    }

    const validToStore: StoredConfirmedEvent[] = [];
    const decrypted: ConfirmedDomainEvent[] = [];
    let skippedCorruptCount = 0;
    let firstCorruptError: unknown = null;
    let afterSeq = 0;
    let lastSeq = 0;
    let highestPulledSeq = 0;
    let lastActivityAt: number;
    let limitReached = false;

    try {
      while (true) {
        const page = await this.api.listEvents(
          keys.groupId,
          keys.accessToken,
          afterSeq,
          this.pullLimit,
        );
        lastSeq = Math.max(lastSeq, page.lastSeq);
        lastActivityAt = page.lastActivityAt;

        let pageMaxSeq = afterSeq;
        const pageCandidates: StoredConfirmedEvent[] = [];

        for (const ev of page.events) {
          if (ev.seq > pageMaxSeq) {
            pageMaxSeq = ev.seq;
          }
          if (ev.seq > highestPulledSeq) {
            highestPulledSeq = ev.seq;
          }
          pageCandidates.push({
            groupId: keys.groupId,
            seq: ev.seq,
            eventId: ev.eventId,
            v: ev.v,
            iv: ev.iv,
            payload: ev.payload,
          });
        }

        const settled = await this.decryptBatchInChunks(keys, pageCandidates);
        for (const outcome of settled) {
          if (outcome.status === 'valid') {
            validToStore.push(outcome.item);
            decrypted.push({
              seq: outcome.item.seq,
              eventId: outcome.item.eventId,
              payload: outcome.payload,
            });
          } else if (outcome.status === 'unsupported_version') {
            // Forward compatibility: persist newer-version envelopes, skip during projection.
            validToStore.push(outcome.item);
          } else {
            skippedCorruptCount += 1;
            if (firstCorruptError === null) {
              firstCorruptError = outcome.error;
            }
          }
        }

        if (!page.hasMore || page.events.length === 0 || pageMaxSeq <= afterSeq) {
          if (page.limitReached === true) {
            limitReached = true;
          }
          break;
        }
        afterSeq = pageMaxSeq;
      }
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.isNotFound) {
          return { status: 'not_found', groupId: keys.groupId };
        }
        return { status: 'offline_or_error', groupId: keys.groupId, error };
      }
      throw error;
    }

    const finalLastSeq = Math.max(highestPulledSeq, lastSeq);

    let baseSnapshot: GroupProjectionSnapshot;
    let state: GroupState;
    try {
      baseSnapshot = applyConfirmedEventsToProjection(
        createInitialProjectionSnapshot(),
        decrypted,
        finalLastSeq,
      );
      state = finalizeGroupProjection(baseSnapshot, []);
    } catch (error) {
      return {
        status: 'corrupted',
        groupId: keys.groupId,
        error: firstCorruptError ?? error,
      };
    }

    if (!state.initialized) {
      return {
        status: 'corrupted',
        groupId: keys.groupId,
        error: firstCorruptError ?? new Error('Group initialization event could not be decrypted.'),
      };
    }

    const record: GroupRecord = {
      groupId: keys.groupId,
      secret,
      status: limitReached ? 'expired' : 'active',
      lastSyncedSeq: finalLastSeq,
      lastActivityAt,
      cachedName: state.name,
      cachedCurrency: state.currencyCode,
      lastOpenedAt: this.now(),
    };

    const initialProjection: StoredGroupProjection | undefined =
      finalLastSeq > 0
        ? {
            groupId: keys.groupId,
            ...baseSnapshot,
          }
        : undefined;

    const savedGroup = await this.storage.saveOpenedRemoteGroup(
      record,
      validToStore,
      initialProjection,
    );

    if (finalLastSeq > 0 && baseSnapshot.projectedSeq <= savedGroup.lastSyncedSeq) {
      this.projectionCache.set(keys.groupId, {
        secret,
        snapshot: baseSnapshot,
      });
    }

    return {
      status: 'opened',
      group: savedGroup,
      state,
      keys,
      skippedCorruptCount,
    };
  }

  /**
   * Synchronizes a locally stored group with the server.
   * Serializes concurrent sync triggers per group and coalesces follow-up passes.
   */
  syncGroup(groupId: string): Promise<SyncOutcome> {
    const existing = this.inFlightSyncs.get(groupId);
    if (existing) {
      this.pendingReruns.add(groupId);
      return existing;
    }

    const runPromise = (async (): Promise<SyncOutcome> => {
      let outcome = await this.runSingleSyncCycle(groupId);
      let totalSkippedCorrupt =
        outcome.status === 'synced' ? (outcome.skippedCorruptCount ?? 0) : 0;

      while (this.pendingReruns.delete(groupId)) {
        // Stop coalesced retries if the group expired or the network is currently unreachable.
        if (outcome.status !== 'synced') {
          break;
        }
        outcome = await this.runSingleSyncCycle(groupId);
        if (outcome.status === 'synced') {
          totalSkippedCorrupt += outcome.skippedCorruptCount ?? 0;
        }
      }

      if (outcome.status === 'synced' && totalSkippedCorrupt > 0) {
        return {
          ...outcome,
          skippedCorruptCount: totalSkippedCorrupt,
        };
      }

      return outcome;
    })().finally(() => {
      this.inFlightSyncs.delete(groupId);
      this.pendingReruns.delete(groupId);
    });

    this.inFlightSyncs.set(groupId, runPromise);
    return runPromise;
  }

  private async runSingleSyncCycle(groupId: string): Promise<SyncOutcome> {
    const group = await this.storage.getGroup(groupId);
    if (!group) {
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }

    // Expired groups remain permanently read-only without any network requests.
    if (group.status === 'expired') {
      return { status: 'expired', groupStatus: 'expired' };
    }

    const keys = await this.getKeysForGroup(group);
    let currentStatus: SyncableGroupStatus = group.status;
    let lastSyncedSeq = group.lastSyncedSeq;
    let hasSeenInit = lastSyncedSeq > 0;
    let pulledCount = 0;
    let pushedCount = 0;
    let skippedCorruptCount = 0;
    let pulledMetadataPatch: CachedGroupMetadataPatch | null = null;
    let pulledMetadataSeq = 0;
    let highestPushedSeq = 0;
    let needsPostPull = false;
    let effectiveMaxBodyBytes = this.pushMaxBodyBytes;

    try {
      // Phase 1: Initial remote creation (local_pending) or initial pull (active).
      if (currentStatus === 'local_pending') {
        const createPhase = await this.runCreateRemoteGroupPhase(
          groupId,
          keys,
          lastSyncedSeq,
          effectiveMaxBodyBytes,
        );
        if (createPhase.emptyOutbox) {
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount: 0,
            pushedCount: 0,
            lastSyncedSeq: createPhase.lastSyncedSeq,
          };
        }

        currentStatus = 'active';
        lastSyncedSeq = createPhase.lastSyncedSeq;
        hasSeenInit = createPhase.hasSeenInit;
        pushedCount += createPhase.pushedCount;
        highestPushedSeq = Math.max(highestPushedSeq, createPhase.highestPushedSeq);
        needsPostPull = createPhase.needsPostPull;
        effectiveMaxBodyBytes = createPhase.effectiveMaxBodyBytes;
      } else {
        const pullPhase = await this.pullAll(groupId, keys, lastSyncedSeq, hasSeenInit);
        pulledCount += pullPhase.pulledCount;
        skippedCorruptCount += pullPhase.skippedCorruptCount;
        lastSyncedSeq = pullPhase.lastSyncedSeq;
        hasSeenInit = pullPhase.hasSeenInit;
        pulledMetadataPatch = mergeMetadataPatch(pulledMetadataPatch, pullPhase.metadataPatch);
        if (pullPhase.metadataPatch) {
          pulledMetadataSeq = Math.max(pulledMetadataSeq, pullPhase.metadataPatchSeq);
        }

        if (pullPhase.limitReached) {
          await this.finalizeExpiredGroup(groupId, pulledMetadataPatch);
          return { status: 'expired', groupStatus: 'expired' };
        }
      }

      // Phase 2: Drain remaining local outbox events in bounded batches.
      const pushPhase = await this.runPushDrainPhase(
        groupId,
        keys,
        lastSyncedSeq,
        hasSeenInit,
        effectiveMaxBodyBytes,
      );
      lastSyncedSeq = pushPhase.lastSyncedSeq;
      hasSeenInit = pushPhase.hasSeenInit;
      pushedCount += pushPhase.pushedCount;
      highestPushedSeq = Math.max(highestPushedSeq, pushPhase.highestPushedSeq);
      needsPostPull = needsPostPull || pushPhase.needsPostPull;
      effectiveMaxBodyBytes = pushPhase.effectiveMaxBodyBytes;

      // Phase 3: Post-pull if concurrent remote writes advanced server lastSeq.
      if (needsPostPull) {
        const postPullPhase = await this.pullAll(groupId, keys, lastSyncedSeq, hasSeenInit);
        pulledCount += postPullPhase.pulledCount;
        skippedCorruptCount += postPullPhase.skippedCorruptCount;
        lastSyncedSeq = postPullPhase.lastSyncedSeq;
        hasSeenInit = postPullPhase.hasSeenInit;
        pulledMetadataPatch = mergeMetadataPatch(pulledMetadataPatch, postPullPhase.metadataPatch);
        if (postPullPhase.metadataPatch) {
          pulledMetadataSeq = Math.max(pulledMetadataSeq, postPullPhase.metadataPatchSeq);
        }

        if (postPullPhase.limitReached) {
          await this.finalizeExpiredGroup(groupId, pulledMetadataPatch);
          return { status: 'expired', groupStatus: 'expired' };
        }
      }

      // Phase 4: Reconcile cached group metadata if remote metadata updates were pulled.
      await this.reconcilePulledMetadata(
        groupId,
        pulledCount,
        pulledMetadataPatch,
        pulledMetadataSeq,
        highestPushedSeq,
      );

      return {
        status: 'synced',
        groupStatus: 'active',
        pulledCount,
        pushedCount,
        lastSyncedSeq,
        ...(skippedCorruptCount > 0 ? { skippedCorruptCount } : {}),
      };
    } catch (error) {
      if (error instanceof ApiError) {
        return this.handleSyncApiError(
          groupId,
          keys,
          error,
          currentStatus,
          lastSyncedSeq,
          hasSeenInit,
          pulledMetadataPatch,
        );
      }

      throw error;
    }
  }

  private async runCreateRemoteGroupPhase(
    groupId: string,
    keys: GroupKeys,
    initialLastSyncedSeq: number,
    initialMaxBodyBytes: number,
  ): Promise<CreatePhaseResult> {
    const outbox = await this.storage.listOutboxEvents(groupId);
    if (outbox.length === 0) {
      return {
        emptyOutbox: true,
        lastSyncedSeq: initialLastSyncedSeq,
        hasSeenInit: initialLastSyncedSeq > 0,
        pushedCount: 0,
        highestPushedSeq: 0,
        needsPostPull: false,
        effectiveMaxBodyBytes: initialMaxBodyBytes,
      };
    }

    let effectiveMaxBodyBytes = initialMaxBodyBytes;
    const tightenBodyBudget = (failedBytes: number): void => {
      if (failedBytes > 1) {
        effectiveMaxBodyBytes = Math.min(effectiveMaxBodyBytes, failedBytes - 1);
      }
    };

    const initialBatch = selectPushEventBatch(
      outbox,
      this.pushBatchSize,
      effectiveMaxBodyBytes,
      groupId,
    );
    const { batch: sentBatch, response: createRes } = await this.pushWith413Split(
      initialBatch,
      (envelopes) => this.api.createGroup(groupId, keys.accessToken, envelopes),
      tightenBodyBudget,
      groupId,
    );

    const committed = await this.storage.commitPushedEvents(
      groupId,
      sentBatch,
      createRes.accepted,
      createRes.lastActivityAt,
      'active',
    );

    let highestPushedSeq = 0;
    for (const entry of createRes.accepted) {
      if (entry.seq > highestPushedSeq) {
        highestPushedSeq = entry.seq;
      }
    }

    return {
      emptyOutbox: false,
      lastSyncedSeq: committed.lastSyncedSeq,
      hasSeenInit: committed.lastSyncedSeq > 0,
      pushedCount: committed.committedCount,
      highestPushedSeq,
      needsPostPull: createRes.lastSeq > committed.lastSyncedSeq,
      effectiveMaxBodyBytes,
    };
  }

  private async runPushDrainPhase(
    groupId: string,
    keys: GroupKeys,
    initialLastSyncedSeq: number,
    initialHasSeenInit: boolean,
    initialMaxBodyBytes: number,
  ): Promise<PushDrainPhaseResult> {
    let lastSyncedSeq = initialLastSyncedSeq;
    let hasSeenInit = initialHasSeenInit;
    let pushedCount = 0;
    let highestPushedSeq = 0;
    let needsPostPull = false;
    let effectiveMaxBodyBytes = initialMaxBodyBytes;

    const tightenBodyBudget = (failedBytes: number): void => {
      if (failedBytes > 1) {
        effectiveMaxBodyBytes = Math.min(effectiveMaxBodyBytes, failedBytes - 1);
      }
    };

    while (true) {
      const outbox = await this.storage.listOutboxEvents(groupId);
      if (outbox.length === 0) {
        break;
      }

      const initialBatch = selectPushEventBatch(outbox, this.pushBatchSize, effectiveMaxBodyBytes);
      const { batch: sentBatch, response: appendRes } = await this.pushWith413Split(
        initialBatch,
        (envelopes) => this.api.appendEvents(groupId, keys.accessToken, envelopes),
        tightenBodyBudget,
      );

      const committed = await this.storage.commitPushedEvents(
        groupId,
        sentBatch,
        appendRes.accepted,
        appendRes.lastActivityAt,
      );
      lastSyncedSeq = committed.lastSyncedSeq;
      if (lastSyncedSeq > 0) {
        hasSeenInit = true;
      }
      pushedCount += committed.committedCount;
      for (const entry of appendRes.accepted) {
        if (entry.seq > highestPushedSeq) {
          highestPushedSeq = entry.seq;
        }
      }

      if (appendRes.lastSeq > lastSyncedSeq) {
        needsPostPull = true;
      }

      // Guard against infinite loop if server accepted nothing from this batch.
      if (committed.committedCount === 0) {
        break;
      }
    }

    return {
      lastSyncedSeq,
      hasSeenInit,
      pushedCount,
      highestPushedSeq,
      needsPostPull,
      effectiveMaxBodyBytes,
    };
  }

  private async reconcilePulledMetadata(
    groupId: string,
    pulledCount: number,
    pulledMetadataPatch: CachedGroupMetadataPatch | null,
    pulledMetadataSeq: number,
    highestPushedSeq: number,
  ): Promise<void> {
    if (pulledCount === 0 || pulledMetadataPatch === null) {
      return;
    }

    if (highestPushedSeq > pulledMetadataSeq) {
      // A local push landed after the pulled metadata update; resolve the exact LWW
      // winner via the incremental projection without re-decrypting old confirmed events.
      await this.refreshCachedGroupMeta(groupId);
    } else {
      await this.applyCachedGroupMetaPatch(groupId, pulledMetadataPatch);
    }
  }

  private async finalizeExpiredGroup(
    groupId: string,
    fallbackMetadataPatch: CachedGroupMetadataPatch | null = null,
  ): Promise<void> {
    await this.storage.markGroupExpiredAndClearOutbox(groupId);
    const refreshed = await this.refreshCachedGroupMeta(groupId);
    if (!refreshed && fallbackMetadataPatch) {
      await this.applyCachedGroupMetaPatch(groupId, fallbackMetadataPatch);
    }
  }

  private async handleSyncApiError(
    groupId: string,
    keys: GroupKeys,
    error: ApiError,
    currentStatus: SyncableGroupStatus,
    lastSyncedSeq: number,
    hasSeenInit: boolean,
    pulledMetadataPatch: CachedGroupMetadataPatch | null,
  ): Promise<SyncOutcome> {
    const transition = classifySyncApiError(error, { currentStatus, lastSyncedSeq });

    if (transition.action === 'mark_expired') {
      let metadataPatch = pulledMetadataPatch;
      if (transition.runFinalPull) {
        try {
          const latestGroup = await this.storage.getGroup(groupId);
          const pullAfterSeq = latestGroup
            ? Math.max(lastSyncedSeq, latestGroup.lastSyncedSeq)
            : lastSyncedSeq;
          const finalPull = await this.pullAll(
            groupId,
            keys,
            pullAfterSeq,
            hasSeenInit || pullAfterSeq > 0,
          );
          metadataPatch = mergeMetadataPatch(metadataPatch, finalPull.metadataPatch);
        } catch {
          // Best-effort final pull: still transition the rejected group to read-only
          // and clear its outbox even if the follow-up pull fails.
        }
      }

      await this.finalizeExpiredGroup(groupId, metadataPatch);
      return { status: 'expired', groupStatus: 'expired' };
    }

    const pendingCount = await this.storage.countOutboxEvents(groupId);

    if (transition.action === 'conflict') {
      return {
        status: 'conflict',
        groupStatus: transition.groupStatus,
        pendingCount,
        error,
      };
    }

    return {
      status: 'offline_or_error',
      groupStatus: transition.groupStatus,
      pendingCount,
      error,
    };
  }

  private async pullAll(
    groupId: string,
    keys: GroupKeys,
    initialAfterSeq: number,
    initialHasSeenInit: boolean,
  ): Promise<PullAllResult> {
    let afterSeq = initialAfterSeq;
    let pulledCount = 0;
    let skippedCorruptCount = 0;
    let metadataPatch: CachedGroupMetadataPatch | null = null;
    let metadataPatchSeq = 0;
    let hasSeenInit = initialHasSeenInit;
    let limitReached = false;

    while (true) {
      const page = await this.api.listEvents(groupId, keys.accessToken, afterSeq, this.pullLimit);

      const orderedEvents = [...page.events].sort((a, b) => a.seq - b.seq);
      const candidates: StoredConfirmedEvent[] = [];
      let pageMaxSeq = afterSeq;

      for (const ev of orderedEvents) {
        if (ev.seq > pageMaxSeq) {
          pageMaxSeq = ev.seq;
        }
        candidates.push({
          groupId,
          seq: ev.seq,
          eventId: ev.eventId,
          v: ev.v,
          iv: ev.iv,
          payload: ev.payload,
        });
      }

      const settled = await this.decryptBatchInChunks(keys, candidates);
      const storedBatch: StoredConfirmedEvent[] = [];

      for (const outcome of settled) {
        if (outcome.status === 'corrupt') {
          skippedCorruptCount += 1;
          continue;
        }

        storedBatch.push(outcome.item);

        if (outcome.status === 'valid') {
          const patch = extractGroupMetadataPatch(outcome.payload);
          if (patch) {
            if (isGroupInitPayload(outcome.payload)) {
              if (!hasSeenInit) {
                hasSeenInit = true;
                metadataPatch = { ...(metadataPatch ?? {}), ...patch };
                metadataPatchSeq = Math.max(metadataPatchSeq, outcome.item.seq);
              }
            } else {
              metadataPatch = { ...(metadataPatch ?? {}), ...patch };
              metadataPatchSeq = Math.max(metadataPatchSeq, outcome.item.seq);
            }
          }
        }
      }

      const nextSyncedSeq = page.hasMore ? pageMaxSeq : Math.max(pageMaxSeq, page.lastSeq);
      const newlyStoredCount = await this.storage.applyPulledEvents(
        groupId,
        storedBatch,
        nextSyncedSeq,
        page.lastActivityAt,
      );

      pulledCount += newlyStoredCount;
      const prevAfterSeq = afterSeq;
      afterSeq = nextSyncedSeq;

      if (!page.hasMore || page.events.length === 0 || pageMaxSeq <= prevAfterSeq) {
        if (page.limitReached === true) {
          limitReached = true;
        }
        break;
      }
    }

    return {
      pulledCount,
      lastSyncedSeq: afterSeq,
      skippedCorruptCount,
      metadataPatch,
      metadataPatchSeq,
      hasSeenInit,
      limitReached,
    };
  }

  private async pushWith413Split<T>(
    initialBatch: readonly StoredOutboxEvent[],
    send: (envelopes: readonly EncryptedEventEnvelope[]) => Promise<T>,
    onPayloadTooLarge: (failedBytes: number) => void,
    groupIdForMeasurement?: string,
  ): Promise<{ readonly batch: readonly StoredOutboxEvent[]; readonly response: T }> {
    let batch = initialBatch;

    while (true) {
      const envelopes = batch.map(toWireEnvelope);
      try {
        const response = await send(envelopes);
        return { batch, response };
      } catch (error) {
        if (error instanceof ApiError && error.isPayloadTooLarge && batch.length > 1) {
          onPayloadTooLarge(measurePushBodyBytes(envelopes, groupIdForMeasurement));
          batch = batch.slice(0, Math.floor(batch.length / 2));
          continue;
        }
        throw error;
      }
    }
  }

  private async applyCachedGroupMetaPatch(
    groupId: string,
    patch: CachedGroupMetadataPatch,
  ): Promise<void> {
    const group = await this.storage.getGroup(groupId);
    if (!group) {
      return;
    }

    const nextName = patch.cachedName ?? group.cachedName;
    const nextCurrency = patch.cachedCurrency ?? group.cachedCurrency;

    if (nextName !== group.cachedName || nextCurrency !== group.cachedCurrency) {
      const update: GroupMetadataPatch = {
        ...(nextName !== group.cachedName ? { cachedName: nextName } : {}),
        ...(nextCurrency !== group.cachedCurrency ? { cachedCurrency: nextCurrency } : {}),
      };
      await this.storage.updateGroup(groupId, update);
    }
  }

  private async refreshCachedGroupMeta(groupId: string): Promise<boolean> {
    const loaded = await this.loadGroupState(groupId);
    if (!loaded || !loaded.state.initialized) {
      return false;
    }

    if (
      loaded.state.name !== loaded.group.cachedName ||
      loaded.state.currencyCode !== loaded.group.cachedCurrency
    ) {
      await this.storage.updateGroup(groupId, {
        cachedName: loaded.state.name,
        cachedCurrency: loaded.state.currencyCode,
      });
    }
    return true;
  }

  /**
   * Fetches `/api/v1/meta` once to refresh the visible operator announcement,
   * locally cached `popularCurrencies`, legal links, and instance limits.
   * Returns `{ ok: false }` offline or on network/server errors without clearing
   * previously cached popular currencies.
   */
  async fetchInstanceMeta(): Promise<InstanceMetaResult> {
    let meta: MetaApiResponse;
    try {
      meta = await this.api.fetchMeta();
    } catch {
      return { ok: false };
    }

    const popularCurrencies = normalizePopularCurrencyCodes(meta.popularCurrencies);
    if (popularCurrencies) {
      try {
        await this.storage.setAppState(
          'popularCurrencies',
          serializePopularCurrencies(popularCurrencies),
        );
      } catch {
        // Best-effort cache persistence; keep the fetched value in memory.
      }
    }

    let announcement: ActiveAnnouncement | null = null;
    if (meta.announcement) {
      const id = meta.announcement.id.trim();
      const text = meta.announcement.text.trim();
      if (id.length > 0 && text.length > 0) {
        const dismissedId = await this.storage.getAppState('dismissedAnnouncementId');
        if (dismissedId !== id) {
          announcement = {
            id,
            text,
            tokens: parseAnnouncementText(text),
          };
        }
      }
    }

    const legal: InstanceLegalLinks = {
      privacyUrl: parseSafeHttpUrl(meta.legal?.privacyUrl),
      imprintUrl: parseSafeHttpUrl(meta.legal?.imprintUrl),
    };

    const limits: InstanceLimits = parseMetaLimits(meta.limits);
    try {
      await this.storage.setAppState('instanceLimits', JSON.stringify(limits));
    } catch {
      // Best-effort cache persistence; keep the fetched value in memory.
    }

    return {
      ok: true,
      announcement,
      popularCurrencies,
      legal,
      limits,
    };
  }

  async dismissAnnouncement(announcementId: string): Promise<void> {
    await this.storage.setAppState('dismissedAnnouncementId', announcementId);
  }
}
