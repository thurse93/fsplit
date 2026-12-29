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
  DomainError,
  extractGroupMetadataPatch,
  MAX_ACTIVE_PARTICIPANTS,
  projectGroupState,
  validateDomainEventPayload,
  type CachedGroupMetadataPatch,
  type ConfirmedDomainEvent,
  type DomainEventPayload,
  type GroupState,
  type PendingDomainEvent,
} from '../domain';
import {
  StorageError,
  type FsplitStorage,
  type GroupRecord,
  type StoredConfirmedEvent,
  type StoredOutboxEvent,
} from '../storage';
import {
  ApiError,
  DEFAULT_PULL_LIMIT,
  MAX_EVENTS_PER_PUSH,
  MAX_PUSH_BODY_BYTES,
  measurePushBodyBytes,
  selectPushEventBatch,
  type FsplitApiClient,
  type MetaApiResponse,
} from './apiClient';
import { parseAnnouncementText, type AnnouncementToken } from './announcement';
import { parseSafeHttpUrl } from './safeUrl';
import { normalizePopularCurrencyCodes, serializePopularCurrencies } from './popularCurrencies';

export const MIN_INITIAL_PARTICIPANTS = 2;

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

export type InstanceMetaResult =
  | {
      readonly ok: true;
      readonly announcement: ActiveAnnouncement | null;
      readonly popularCurrencies: readonly string[] | undefined;
      readonly legal: InstanceLegalLinks;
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

function toWireEnvelope(event: StoredOutboxEvent): EncryptedEventEnvelope {
  return {
    eventId: event.eventId,
    v: event.v,
    iv: event.iv,
    payload: event.payload,
  };
}

/**
 * Coordinates client cryptography, domain projection, local IndexedDB persistence,
 * and synchronization with the Blind-Peer server across all four group lifecycle states.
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

  private async validateConfirmedEvent(
    keys: GroupKeys,
    event: StoredConfirmedEvent,
  ): Promise<'valid' | 'unsupported_version' | 'corrupt'> {
    try {
      await decryptEvent(keys, event);
      return 'valid';
    } catch (error) {
      // Forward compatibility: preserve envelopes from newer protocol versions without warning.
      if (error instanceof CryptoError && error.code === 'unsupported_version') {
        return 'unsupported_version';
      }
      return 'corrupt';
    }
  }

  private async decryptConfirmed(
    keys: GroupKeys,
    stored: readonly StoredConfirmedEvent[],
  ): Promise<{ readonly events: ConfirmedDomainEvent[]; readonly skippedCorruptCount: number }> {
    const events: ConfirmedDomainEvent[] = [];
    let skippedCorruptCount = 0;

    for (const ev of stored) {
      try {
        const payload = await decryptEvent(keys, ev);
        events.push({ seq: ev.seq, eventId: ev.eventId, payload });
      } catch (error) {
        // Forward compatibility: skip events written by a newer protocol version silently.
        if (error instanceof CryptoError && error.code === 'unsupported_version') {
          continue;
        }
        // Defensive fallback: skip corrupted local entries so the group remains openable.
        skippedCorruptCount += 1;
      }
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
      cachedName: initialMetadata?.cachedName ?? initPayload.data.name,
      cachedCurrency: initialMetadata?.cachedCurrency ?? initPayload.data.currencyCode,
      lastOpenedAt: createdDate.getTime(),
      selfParticipantId,
    };

    await this.storage.createLocalGroup(record, envelopes);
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
   * Decrypts confirmed and pending events from local storage and returns the projected state.
   */
  async loadGroupState(groupId: string): Promise<LoadedGroup | undefined> {
    const group = await this.storage.getGroup(groupId);
    if (!group) {
      return undefined;
    }

    const keys = await this.getKeysForGroup(group);
    const [confirmedStored, outboxStored] = await Promise.all([
      this.storage.listConfirmedEvents(groupId),
      this.storage.listOutboxEvents(groupId),
    ]);

    const [confirmedResult, pending] = await Promise.all([
      this.decryptConfirmed(keys, confirmedStored),
      this.decryptOutbox(keys, outboxStored),
    ]);

    const state = projectGroupState(confirmedResult.events, pending);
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
   * - Otherwise pulls from the server, validates and decrypts events before persistence,
   *   skips individual corrupt follow-up events while advancing lastSyncedSeq, and rejects
   *   with `corrupted` (without persisting) if no valid group.init can be decrypted.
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

    try {
      while (true) {
        const page = await this.api.listEvents(
          keys.groupId,
          keys.accessToken,
          afterSeq,
          this.pullLimit,
        );
        lastSeq = Math.max(lastSeq, page.lastSeq);

        let pageMaxSeq = afterSeq;
        for (const ev of page.events) {
          if (ev.seq > pageMaxSeq) {
            pageMaxSeq = ev.seq;
          }
          if (ev.seq > highestPulledSeq) {
            highestPulledSeq = ev.seq;
          }

          const storedEvent: StoredConfirmedEvent = {
            groupId: keys.groupId,
            seq: ev.seq,
            eventId: ev.eventId,
            v: ev.v,
            iv: ev.iv,
            payload: ev.payload,
          };

          try {
            const payload = await decryptEvent(keys, storedEvent);
            validToStore.push(storedEvent);
            decrypted.push({ seq: storedEvent.seq, eventId: storedEvent.eventId, payload });
          } catch (error) {
            if (error instanceof CryptoError && error.code === 'unsupported_version') {
              // Forward compatibility: persist newer-version envelopes, skip during projection.
              validToStore.push(storedEvent);
              continue;
            }
            skippedCorruptCount += 1;
            if (firstCorruptError === null) {
              firstCorruptError = error;
            }
          }
        }

        if (!page.hasMore || page.events.length === 0 || pageMaxSeq <= afterSeq) {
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

    let state: GroupState;
    try {
      state = projectGroupState(decrypted, []);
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

    const finalLastSeq = Math.max(highestPulledSeq, lastSeq);

    const record: GroupRecord = {
      groupId: keys.groupId,
      secret,
      status: 'active',
      lastSyncedSeq: finalLastSeq,
      cachedName: state.name,
      cachedCurrency: state.currencyCode,
      lastOpenedAt: this.now(),
    };

    const savedGroup = await this.storage.saveOpenedRemoteGroup(record, validToStore);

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
    let currentStatus = group.status;
    let lastSyncedSeq = group.lastSyncedSeq;
    let pulledCount = 0;
    let pushedCount = 0;
    let skippedCorruptCount = 0;
    let needsPostPull = false;
    let effectiveMaxBodyBytes = this.pushMaxBodyBytes;

    const tightenBodyBudget = (failedBytes: number): void => {
      if (failedBytes > 1) {
        effectiveMaxBodyBytes = Math.min(effectiveMaxBodyBytes, failedBytes - 1);
      }
    };

    try {
      // Lifecycle 1: local_pending -> create group on server via POST /api/v1/groups
      if (currentStatus === 'local_pending') {
        const outbox = await this.storage.listOutboxEvents(groupId);
        if (outbox.length === 0) {
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount: 0,
            pushedCount: 0,
            lastSyncedSeq,
          };
        }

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
          'active',
        );
        currentStatus = 'active';
        lastSyncedSeq = committed.lastSyncedSeq;
        pushedCount += committed.committedCount;

        if (createRes.lastSeq > lastSyncedSeq) {
          needsPostPull = true;
        }
      } else {
        // Lifecycle 2 Step 1 (Pull): fetch remote events before pushing local outbox.
        const pullRes = await this.pullAll(groupId, keys, lastSyncedSeq);
        pulledCount += pullRes.pulledCount;
        skippedCorruptCount += pullRes.skippedCorruptCount;
        lastSyncedSeq = pullRes.lastSyncedSeq;
      }

      // Lifecycle 2 Step 2 (Push): drain remaining outbox within count and serialized byte limits.
      while (true) {
        const outbox = await this.storage.listOutboxEvents(groupId);
        if (outbox.length === 0) {
          break;
        }

        const initialBatch = selectPushEventBatch(
          outbox,
          this.pushBatchSize,
          effectiveMaxBodyBytes,
        );
        const { batch: sentBatch, response: appendRes } = await this.pushWith413Split(
          initialBatch,
          (envelopes) => this.api.appendEvents(groupId, keys.accessToken, envelopes),
          tightenBodyBudget,
        );

        const committed = await this.storage.commitPushedEvents(
          groupId,
          sentBatch,
          appendRes.accepted,
        );
        lastSyncedSeq = committed.lastSyncedSeq;
        pushedCount += committed.committedCount;

        if (appendRes.lastSeq > lastSyncedSeq) {
          needsPostPull = true;
        }

        // Guard against infinite loop if server accepted nothing from this batch.
        if (committed.committedCount === 0) {
          break;
        }
      }

      // Lifecycle 2 Step 3 (Post-Pull): close sequence gaps caused by concurrent remote writes.
      if (needsPostPull) {
        const postPullRes = await this.pullAll(groupId, keys, lastSyncedSeq);
        pulledCount += postPullRes.pulledCount;
        skippedCorruptCount += postPullRes.skippedCorruptCount;
        lastSyncedSeq = postPullRes.lastSyncedSeq;
      }

      if (pulledCount > 0) {
        await this.refreshCachedGroupMeta(groupId);
      }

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
        // Active groups that have synced at least once transition permanently to expired on 404
        // (zombie-group protection). Never-synced active groups (lastSyncedSeq === 0, e.g. imported
        // links whose creator is still offline in local_pending) remain retryable as active.
        if (error.isNotFound && currentStatus === 'active' && lastSyncedSeq > 0) {
          await this.storage.updateGroup(groupId, { status: 'expired' });
          return { status: 'expired', groupStatus: 'expired' };
        }

        const pendingCount = await this.storage.countOutboxEvents(groupId);

        if (error.isConflict && currentStatus === 'local_pending') {
          return {
            status: 'conflict',
            groupStatus: 'local_pending',
            pendingCount,
            error,
          };
        }

        return {
          status: 'offline_or_error',
          groupStatus: currentStatus,
          pendingCount,
          error,
        };
      }

      throw error;
    }
  }

  private async pullAll(
    groupId: string,
    keys: GroupKeys,
    initialAfterSeq: number,
  ): Promise<{ pulledCount: number; lastSyncedSeq: number; skippedCorruptCount: number }> {
    let afterSeq = initialAfterSeq;
    let pulledCount = 0;
    let skippedCorruptCount = 0;

    while (true) {
      const page = await this.api.listEvents(groupId, keys.accessToken, afterSeq, this.pullLimit);

      const storedBatch: StoredConfirmedEvent[] = [];
      let pageMaxSeq = afterSeq;

      for (const ev of page.events) {
        if (ev.seq > pageMaxSeq) {
          pageMaxSeq = ev.seq;
        }

        const candidate: StoredConfirmedEvent = {
          groupId,
          seq: ev.seq,
          eventId: ev.eventId,
          v: ev.v,
          iv: ev.iv,
          payload: ev.payload,
        };

        const validation = await this.validateConfirmedEvent(keys, candidate);
        if (validation === 'corrupt') {
          skippedCorruptCount += 1;
          continue;
        }

        storedBatch.push(candidate);
      }

      const nextSyncedSeq = page.hasMore ? pageMaxSeq : Math.max(pageMaxSeq, page.lastSeq);
      const newlyStoredCount = await this.storage.applyPulledEvents(
        groupId,
        storedBatch,
        nextSyncedSeq,
      );

      pulledCount += newlyStoredCount;
      const prevAfterSeq = afterSeq;
      afterSeq = nextSyncedSeq;

      if (!page.hasMore || page.events.length === 0 || pageMaxSeq <= prevAfterSeq) {
        break;
      }
    }

    return { pulledCount, lastSyncedSeq: afterSeq, skippedCorruptCount };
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

  private async refreshCachedGroupMeta(groupId: string): Promise<void> {
    const loaded = await this.loadGroupState(groupId);
    if (!loaded || !loaded.state.initialized) {
      return;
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
  }

  /**
   * Fetches `/api/v1/meta` once to refresh both the visible operator announcement
   * and the locally cached `popularCurrencies` list in IndexedDB `appState`.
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

    return {
      ok: true,
      announcement,
      popularCurrencies,
      legal,
    };
  }

  async dismissAnnouncement(announcementId: string): Promise<void> {
    await this.storage.setAppState('dismissedAnnouncementId', announcementId);
  }
}
