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
  StaleSyncError,
  type FsplitStorage,
  type HistoryRebuildInput,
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
  type KnownPosition,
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

export interface HistoryBuildProgress {
  readonly processedEvents: number;
  readonly totalEvents?: number;
}

export interface CreatedLocalGroup extends LoadedGroup {
  readonly keys: GroupKeys;
}

export type OpenGroupFromSecretResult =
  | {
      readonly status: 'existing';
      readonly group: GroupRecord;
      readonly keys: GroupKeys;
      readonly skippedCorruptCount?: number;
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
      readonly historyRebuilt?: boolean;
      readonly discardedOutboxCount?: number;
      /** Count of server events skipped during pull because decryption or validation failed (present when > 0). */
      readonly skippedCorruptCount?: number;
    }
  | {
      readonly status: 'expired';
      readonly groupStatus: 'expired';
    }
  | {
      readonly status: 'blocked';
      readonly groupStatus: 'active';
      readonly pendingCount: number;
      readonly reason: 'event_limit';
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
  readonly legalUrl: string | null;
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
  readonly historyGeneration: number;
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

class BatchLimitError extends ApiError {
  constructor(
    error: ApiError,
    readonly batch: readonly StoredOutboxEvent[],
  ) {
    super(error.kind, error.status, error.code, error.message);
  }
}

interface HistoryRebuildResult {
  readonly pulledCount: number;
  readonly lastSyncedSeq: number;
  readonly skippedCorruptCount: number;
  readonly discardedOutboxCount: number;
}

interface DownloadedHistory {
  readonly snapshot: GroupProjectionSnapshot;
  readonly lastSyncedSeq: number;
  readonly lastSeqMark?: string;
  readonly lastActivityAt: number;
  readonly limitReached: boolean;
  readonly processedEvents: number;
  readonly skippedCorruptCount: number;
  readonly firstCorruptError: unknown | null;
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

function isValidSeqMark(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(value)) {
    return false;
  }
  try {
    const standard = value.replace(/-/g, '+').replace(/_/g, '/') + '==';
    const bytes = globalThis.atob(standard);
    const canonical = globalThis
      .btoa(bytes)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return bytes.length === 16 && canonical === value;
  } catch {
    return false;
  }
}

function assertPositionedEvent(event: { readonly seq: number; readonly seqMark: string }): void {
  if (!Number.isSafeInteger(event.seq) || event.seq < 1 || !isValidSeqMark(event.seqMark)) {
    throw new Error('The server returned an invalid event position.');
  }
}

function validateOrderedPage(
  events: readonly { readonly seq: number; readonly seqMark: string }[],
  afterSeq: number,
): number {
  let pageMaxSeq = afterSeq;
  for (const event of events) {
    assertPositionedEvent(event);
    if (event.seq !== pageMaxSeq + 1) {
      throw new Error('The server returned events outside the requested history page order.');
    }
    pageMaxSeq = event.seq;
  }
  return pageMaxSeq;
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
  private readonly groupChangeListeners = new Set<(groupId: string) => void>();
  private readonly historyProgressListeners = new Set<
    (groupId: string, progress: HistoryBuildProgress | null) => void
  >();
  private readonly syncChannel: BroadcastChannel | null;

  constructor(options: SyncEngineOptions) {
    this.storage = options.storage;
    this.api = options.api;
    this.generateId = options.generateId ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => Date.now());
    this.pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
    this.pushBatchSize = options.pushBatchSize ?? MAX_EVENTS_PER_PUSH;
    this.pushMaxBodyBytes = options.pushMaxBodyBytes ?? MAX_PUSH_BODY_BYTES;
    this.syncChannel =
      typeof window !== 'undefined' && typeof globalThis.BroadcastChannel !== 'undefined'
        ? new BroadcastChannel('fsplit_group_sync')
        : null;
    if (this.syncChannel) {
      this.syncChannel.onmessage = (event: MessageEvent<unknown>) => {
        const message = event.data;
        if (
          typeof message === 'object' &&
          message !== null &&
          'groupId' in message &&
          typeof message.groupId === 'string'
        ) {
          this.projectionCache.delete(message.groupId);
          this.notifyGroupChangeListeners(message.groupId);
        }
      };
    }
  }

  subscribeGroupChanges(listener: (groupId: string) => void): () => void {
    this.groupChangeListeners.add(listener);
    return () => this.groupChangeListeners.delete(listener);
  }

  subscribeHistoryProgress(
    listener: (groupId: string, progress: HistoryBuildProgress | null) => void,
  ): () => void {
    this.historyProgressListeners.add(listener);
    return () => this.historyProgressListeners.delete(listener);
  }

  private publishHistoryProgress(groupId: string, progress: HistoryBuildProgress | null): void {
    for (const listener of this.historyProgressListeners) {
      listener(groupId, progress);
    }
  }

  private publishGroupChanged(groupId: string): void {
    this.projectionCache.delete(groupId);
    this.notifyGroupChangeListeners(groupId);
    this.syncChannel?.postMessage({ groupId });
  }

  private notifyGroupChangeListeners(groupId: string): void {
    for (const listener of this.groupChangeListeners) {
      listener(groupId);
    }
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
    expectedGeneration: number,
    localPatch?: Pick<GroupMetadataPatch, 'selfParticipantId'>,
  ): Promise<StoredOutboxEvent[]> {
    // Validate and normalize every payload up front before opening IndexedDB or encrypting.
    const normalizedPayloads = payloads.map((payload) => validateDomainEventPayload(payload));

    const group = await this.storage.getGroup(groupId);
    if (!group) {
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }
    if ((group.historyGeneration ?? 0) !== expectedGeneration) {
      throw new StaleSyncError();
    }
    if (group.status === 'expired') {
      throw new StorageError('group_expired', `Group ${groupId} is expired and read-only`);
    }
    if (group.rebuildRequired || group.serverLimitReached) {
      throw new StorageError('group_read_only', `Group ${groupId} is currently read-only`);
    }
    if (group.status === 'active' && group.lastSyncedSeq === 0) {
      throw new StorageError('group_read_only', `Group ${groupId} has not been initialized`);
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

    return this.storage.enqueueOutboxEvents(
      groupId,
      envelopes,
      expectedGeneration,
      metadataPatch || localPatch ? { ...metadataPatch, ...localPatch } : undefined,
    );
  }

  async enqueueGroupEvent(
    groupId: string,
    payload: DomainEventPayload,
    expectedGeneration: number,
    localPatch?: Pick<GroupMetadataPatch, 'selfParticipantId'>,
  ): Promise<StoredOutboxEvent> {
    const stored = await this.enqueueGroupEvents(
      groupId,
      [payload],
      expectedGeneration,
      localPatch,
    );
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
    if (group.rebuildRequired) {
      this.projectionCache.delete(groupId);
      return {
        group,
        state: finalizeGroupProjection(createInitialProjectionSnapshot(), []),
        pendingCount: 0,
        skippedCorruptCount: 0,
      };
    }

    let baseSnapshot: GroupProjectionSnapshot = createInitialProjectionSnapshot();
    let needsRebuild = false;
    let cacheWarm = false;
    const historyGeneration = group.historyGeneration ?? 0;

    if (group.lastSyncedSeq > 0) {
      const memCached = this.projectionCache.get(groupId);
      if (
        memCached &&
        memCached.secret === group.secret &&
        memCached.historyGeneration === historyGeneration &&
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
        const persisted = await this.storage.putProjectionForHistory(groupId, historyGeneration, {
          groupId,
          ...confirmedSnapshot,
        });
        if (!persisted) {
          this.projectionCache.delete(groupId);
          return this.loadGroupState(groupId);
        }
        this.projectionCache.set(groupId, {
          secret: group.secret,
          historyGeneration,
          snapshot: confirmedSnapshot,
        });
      } else if (!cacheWarm) {
        this.projectionCache.set(groupId, {
          secret: group.secret,
          historyGeneration,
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

  /** Downloads encrypted pages while incrementally projecting their decrypted events. */
  private async downloadAndProjectHistory(
    groupId: string,
    keys: GroupKeys,
    stageId: string,
    onProgress?: (progress: HistoryBuildProgress) => void,
  ): Promise<DownloadedHistory> {
    let snapshot = createInitialProjectionSnapshot();
    let afterSeq = 0;
    let lastSyncedSeq: number;
    let lastSeqMark: string | undefined;
    let lastActivityAt: number;
    let limitReached: boolean;
    let processedEvents = 0;
    let skippedCorruptCount = 0;
    let firstCorruptError: unknown | null = null;
    let knownPosition: KnownPosition = { seq: 0 };

    while (true) {
      const page = await this.api.listEvents(
        groupId,
        keys.accessToken,
        afterSeq,
        this.pullLimit,
        knownPosition,
      );
      lastActivityAt = page.lastActivityAt;
      limitReached = page.limitReached === true;
      const pageMaxSeq = validateOrderedPage(page.events, afterSeq);
      const candidates: StoredConfirmedEvent[] = page.events.map((event) => ({
        groupId,
        seq: event.seq,
        seqMark: event.seqMark,
        eventId: event.eventId,
        v: event.v,
        iv: event.iv,
        payload: event.payload,
      }));

      if (
        (page.events.length === 0 && (page.hasMore || page.lastSeq > afterSeq)) ||
        (!page.hasMore && pageMaxSeq < page.lastSeq) ||
        (page.hasMore && pageMaxSeq >= page.lastSeq)
      ) {
        throw new Error('The server returned an incomplete history page.');
      }

      await this.storage.stageConfirmedEvents(stageId, groupId, candidates);
      const settled = await this.decryptBatchInChunks(keys, candidates);
      const decryptedPage: ConfirmedDomainEvent[] = [];
      for (const outcome of settled) {
        if (outcome.status === 'valid') {
          decryptedPage.push({
            seq: outcome.item.seq,
            eventId: outcome.item.eventId,
            payload: outcome.payload,
          });
        } else if (outcome.status === 'corrupt') {
          skippedCorruptCount += 1;
          if (firstCorruptError === null) {
            firstCorruptError = outcome.error;
          }
        }
      }

      snapshot = applyConfirmedEventsToProjection(snapshot, decryptedPage, pageMaxSeq);
      lastSyncedSeq = Math.max(page.lastSeq, pageMaxSeq);
      processedEvents += candidates.length;
      if (candidates.length > 0) {
        const lastPageEvent = candidates[candidates.length - 1];
        lastSeqMark = lastPageEvent?.seqMark;
      }
      const progress: HistoryBuildProgress = {
        processedEvents,
        ...(page.lastSeq > 0 ? { totalEvents: page.lastSeq } : {}),
      };
      this.publishHistoryProgress(groupId, progress);
      onProgress?.(progress);

      if (!page.hasMore) {
        break;
      }
      if (pageMaxSeq <= afterSeq) {
        throw new Error('The server returned a non-progressing history page.');
      }
      afterSeq = pageMaxSeq;
      const latestEvent = candidates[candidates.length - 1];
      if (!latestEvent) {
        throw new Error('The server returned an empty page while more events remain.');
      }
      knownPosition = { seq: latestEvent.seq, seqMark: latestEvent.seqMark };
    }

    if (lastSyncedSeq > 0 && (snapshot.projectedSeq !== lastSyncedSeq || !lastSeqMark)) {
      throw new Error('The server history is missing its final event position.');
    }

    return {
      snapshot,
      lastSyncedSeq,
      ...(lastSeqMark !== undefined ? { lastSeqMark } : {}),
      lastActivityAt,
      limitReached,
      processedEvents,
      skippedCorruptCount,
      firstCorruptError,
    };
  }

  /**
   * Opens a shared group link and persists the new group only after its full history is valid.
   * Existing initialized groups are returned without downloading their history again.
   */
  async openGroupFromSecret(
    secret: string,
    onProgress?: (progress: HistoryBuildProgress) => void,
  ): Promise<OpenGroupFromSecretResult> {
    const keys = await this.getKeysForSecret(secret);
    const existing = await this.storage.getGroup(keys.groupId);

    if (
      existing &&
      (existing.status !== 'active' || existing.lastSyncedSeq > 0 || existing.rebuildRequired)
    ) {
      const updated =
        (await this.storage.updateGroup(keys.groupId, { lastOpenedAt: this.now() })) ?? existing;
      return {
        status: 'existing',
        group: updated,
        keys,
      };
    }

    return this.buildOpenedRemoteGroup(secret, keys, existing, this.now(), onProgress);
  }

  private async buildOpenedRemoteGroup(
    secret: string,
    keys: GroupKeys,
    existing: GroupRecord | undefined,
    lastOpenedAt: number,
    onProgress?: (progress: HistoryBuildProgress) => void,
  ): Promise<OpenGroupFromSecretResult> {
    const stageId = this.generateId();
    return this.storage.withHistoryStage(stageId, keys.groupId, async () => {
      try {
        const history = await this.downloadAndProjectHistory(
          keys.groupId,
          keys,
          stageId,
          onProgress,
        );
        const { snapshot, lastSeqMark, lastActivityAt, limitReached, skippedCorruptCount } =
          history;
        const finalLastSeq = history.lastSyncedSeq;

        let state: GroupState;
        try {
          state = finalizeGroupProjection(snapshot, []);
        } catch (error) {
          return {
            status: 'corrupted',
            groupId: keys.groupId,
            error: history.firstCorruptError ?? error,
          };
        }

        if (!state.initialized) {
          return {
            status: 'corrupted',
            groupId: keys.groupId,
            error:
              history.firstCorruptError ??
              new Error('Group initialization event could not be decrypted.'),
          };
        }

        const record: GroupRecord = {
          groupId: keys.groupId,
          secret,
          status: 'active',
          lastSyncedSeq: finalLastSeq,
          knownSeq: finalLastSeq,
          ...(lastSeqMark !== undefined ? { knownSeqMark: lastSeqMark } : {}),
          serverLimitReached: limitReached,
          lastActivityAt,
          cachedName: state.name,
          cachedCurrency: state.currencyCode,
          lastOpenedAt,
        };

        const initialProjection: StoredGroupProjection | undefined =
          finalLastSeq > 0
            ? {
                groupId: keys.groupId,
                ...snapshot,
              }
            : undefined;

        const savedGroup = await this.storage.saveOpenedRemoteGroup(
          record,
          stageId,
          initialProjection,
          existing ? (existing.historyGeneration ?? 0) : undefined,
        );
        if (
          savedGroup.status === 'active' &&
          savedGroup.lastSyncedSeq === 0 &&
          !savedGroup.rebuildRequired
        ) {
          return {
            status: 'corrupted',
            groupId: keys.groupId,
            error: new Error('The imported group could not be initialized safely.'),
          };
        }

        if (savedGroup !== record) {
          return {
            status: 'existing',
            group: savedGroup,
            keys,
            ...(savedGroup.lastSyncedSeq === finalLastSeq && savedGroup.knownSeqMark === lastSeqMark
              ? { skippedCorruptCount }
              : {}),
          };
        }

        if (finalLastSeq > 0 && snapshot.projectedSeq <= savedGroup.lastSyncedSeq) {
          this.projectionCache.set(keys.groupId, {
            secret,
            historyGeneration: savedGroup.historyGeneration ?? 0,
            snapshot,
          });
        }

        return {
          status: 'opened',
          group: savedGroup,
          state,
          keys,
          skippedCorruptCount,
        };
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.isNotFound && !existing) {
            return { status: 'not_found', groupId: keys.groupId };
          }
          return { status: 'offline_or_error', groupId: keys.groupId, error };
        }
        throw error;
      }
    });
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
      let outcome = await this.runSingleSyncCycleWithStaleRetry(groupId);
      let totalSkippedCorrupt =
        outcome.status === 'synced' ? (outcome.skippedCorruptCount ?? 0) : 0;

      while (this.pendingReruns.delete(groupId)) {
        // Stop coalesced retries if the group expired or the network is currently unreachable.
        if (outcome.status !== 'synced') {
          break;
        }
        outcome = await this.runSingleSyncCycleWithStaleRetry(groupId);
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

  private async runSingleSyncCycleWithStaleRetry(groupId: string): Promise<SyncOutcome> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const outcome = await this.runSingleSyncCycle(groupId);
        this.publishGroupChanged(groupId);
        return outcome;
      } catch (error) {
        if (!(error instanceof StaleSyncError)) {
          throw error;
        }
      }
    }
    throw new StaleSyncError();
  }

  private async runSingleSyncCycle(groupId: string): Promise<SyncOutcome> {
    let group = await this.storage.getGroup(groupId);
    if (!group) {
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }

    // Expired groups remain permanently read-only without any network requests.
    if (group.status === 'expired') {
      return { status: 'expired', groupStatus: 'expired' };
    }

    const keys = await this.getKeysForGroup(group);
    let initiallyPulledCount = 0;
    let initiallySkippedCorruptCount = 0;
    if (group.status === 'active' && group.lastSyncedSeq === 0 && !group.rebuildRequired) {
      const opened = await this.buildOpenedRemoteGroup(
        group.secret,
        keys,
        group,
        group.lastOpenedAt,
      );
      if (opened.status === 'offline_or_error') {
        return {
          status: 'offline_or_error',
          groupStatus: 'active',
          pendingCount: await this.storage.countOutboxEvents(groupId),
          error: opened.error,
        };
      }
      if (opened.status === 'corrupted') {
        throw opened.error;
      }
      if (opened.status === 'not_found') {
        throw new Error('An existing group could not be initialized.');
      }
      group = opened.group;
      if (group.status === 'expired') {
        return { status: 'expired', groupStatus: 'expired' };
      }
      if (group.status === 'active' && group.lastSyncedSeq === 0 && !group.rebuildRequired) {
        throw new StaleSyncError();
      }
      initiallyPulledCount = group.lastSyncedSeq;
      initiallySkippedCorruptCount = opened.skippedCorruptCount ?? 0;
    }
    const historyGeneration = group.historyGeneration ?? 0;
    if (group.rebuildRequired) {
      this.publishGroupChanged(groupId);
      return this.runHistoryRebuild(groupId, keys, historyGeneration);
    }

    let currentStatus: SyncableGroupStatus = group.status;
    let lastSyncedSeq = group.lastSyncedSeq;
    let hasSeenInit = lastSyncedSeq > 0;
    let pulledCount = initiallyPulledCount;
    let pushedCount = 0;
    let skippedCorruptCount = initiallySkippedCorruptCount;
    let pulledMetadataPatch: CachedGroupMetadataPatch | null = null;
    let pulledMetadataSeq = 0;
    let highestPushedSeq = 0;
    let needsPostPull = false;
    let effectiveMaxBodyBytes = this.pushMaxBodyBytes;

    try {
      // Phase 1: Initial remote creation (local_pending) or initial pull (active).
      if (currentStatus === 'local_pending') {
        if ((await this.storage.countOutboxEvents(groupId)) === 0) {
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount: 0,
            pushedCount: 0,
            lastSyncedSeq,
          };
        }
        const createPhase = await this.storage.withGroupPushLock(groupId, async () => {
          const current = await this.storage.getGroup(groupId);
          if (
            !current ||
            current.status !== 'local_pending' ||
            current.rebuildRequired ||
            (current.historyGeneration ?? 0) !== historyGeneration
          ) {
            throw new StaleSyncError();
          }
          return this.runCreateRemoteGroupPhase(
            groupId,
            keys,
            lastSyncedSeq,
            effectiveMaxBodyBytes,
            historyGeneration,
          );
        });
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
        const pullPhase = await this.pullAll(
          groupId,
          keys,
          lastSyncedSeq,
          hasSeenInit,
          historyGeneration,
        );
        pulledCount += pullPhase.pulledCount;
        skippedCorruptCount += pullPhase.skippedCorruptCount;
        lastSyncedSeq = pullPhase.lastSyncedSeq;
        hasSeenInit = pullPhase.hasSeenInit;
        pulledMetadataPatch = mergeMetadataPatch(pulledMetadataPatch, pullPhase.metadataPatch);
        if (pullPhase.metadataPatch) {
          pulledMetadataSeq = Math.max(pulledMetadataSeq, pullPhase.metadataPatchSeq);
        }

        if (pullPhase.limitReached) {
          await this.reconcilePulledMetadata(
            groupId,
            pulledCount,
            pulledMetadataPatch,
            pulledMetadataSeq,
            highestPushedSeq,
            historyGeneration,
          );
          const pendingCount = await this.storage.countOutboxEvents(groupId);
          if (pendingCount > 0) {
            return {
              status: 'blocked',
              groupStatus: 'active',
              pendingCount,
              reason: 'event_limit',
            };
          }
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount,
            pushedCount: 0,
            lastSyncedSeq,
            ...(skippedCorruptCount > 0 ? { skippedCorruptCount } : {}),
          };
        }
      }

      // Phase 2: Drain remaining local outbox events in bounded batches.
      if ((await this.storage.countOutboxEvents(groupId)) > 0) {
        const pushPhase = await this.storage.withGroupPushLock(groupId, async () => {
          const current = await this.storage.getGroup(groupId);
          if (
            !current ||
            current.status !== 'active' ||
            current.rebuildRequired ||
            (current.historyGeneration ?? 0) !== historyGeneration
          ) {
            throw new StaleSyncError();
          }
          const startSeq = Math.max(lastSyncedSeq, current.lastSyncedSeq);
          try {
            return await this.runPushDrainPhase(
              groupId,
              keys,
              startSeq,
              hasSeenInit || startSeq > 0,
              effectiveMaxBodyBytes,
              historyGeneration,
            );
          } catch (error) {
            if (error instanceof BatchLimitError) {
              await this.storage.markBatchBlocked(groupId, historyGeneration, error.batch);
            }
            throw error;
          }
        });
        lastSyncedSeq = pushPhase.lastSyncedSeq;
        hasSeenInit = pushPhase.hasSeenInit;
        pushedCount += pushPhase.pushedCount;
        highestPushedSeq = Math.max(highestPushedSeq, pushPhase.highestPushedSeq);
        needsPostPull = needsPostPull || pushPhase.needsPostPull;
        effectiveMaxBodyBytes = pushPhase.effectiveMaxBodyBytes;
      }

      // Phase 3: Post-pull if concurrent remote writes advanced server lastSeq.
      if (needsPostPull) {
        const postPullPhase = await this.pullAll(
          groupId,
          keys,
          lastSyncedSeq,
          hasSeenInit,
          historyGeneration,
        );
        pulledCount += postPullPhase.pulledCount;
        skippedCorruptCount += postPullPhase.skippedCorruptCount;
        lastSyncedSeq = postPullPhase.lastSyncedSeq;
        hasSeenInit = postPullPhase.hasSeenInit;
        pulledMetadataPatch = mergeMetadataPatch(pulledMetadataPatch, postPullPhase.metadataPatch);
        if (postPullPhase.metadataPatch) {
          pulledMetadataSeq = Math.max(pulledMetadataSeq, postPullPhase.metadataPatchSeq);
        }

        if (postPullPhase.limitReached) {
          await this.reconcilePulledMetadata(
            groupId,
            pulledCount,
            pulledMetadataPatch,
            pulledMetadataSeq,
            highestPushedSeq,
            historyGeneration,
          );
          const pendingCount = await this.storage.countOutboxEvents(groupId);
          if (pendingCount > 0) {
            return {
              status: 'blocked',
              groupStatus: 'active',
              pendingCount,
              reason: 'event_limit',
            };
          }
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount,
            pushedCount,
            lastSyncedSeq,
            ...(skippedCorruptCount > 0 ? { skippedCorruptCount } : {}),
          };
        }
      }

      // Phase 4: Reconcile cached group metadata if remote metadata updates were pulled.
      await this.reconcilePulledMetadata(
        groupId,
        pulledCount,
        pulledMetadataPatch,
        pulledMetadataSeq,
        highestPushedSeq,
        historyGeneration,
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
        if (error.isHistoryConflict) {
          return this.startHistoryRebuild(groupId, keys, historyGeneration);
        }
        return this.handleSyncApiError(
          groupId,
          keys,
          error,
          currentStatus,
          lastSyncedSeq,
          hasSeenInit,
          pulledMetadataPatch,
          historyGeneration,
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
    historyGeneration: number,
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

    for (const accepted of createRes.accepted) {
      assertPositionedEvent(accepted);
    }
    const committed = await this.storage.commitPushedEvents(
      groupId,
      sentBatch,
      createRes.accepted,
      createRes.lastActivityAt,
      'active',
      historyGeneration,
      createRes.limitReached,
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
    historyGeneration: number,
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
      const { events: outbox, blockedBatchEventIds } = await this.storage.getOutboxForHistory(
        groupId,
        historyGeneration,
      );
      if (outbox.length === 0) {
        break;
      }

      const knownPosition = await this.getValidatedKnownPosition(groupId);
      const blockedEvents = new Map(outbox.map((event) => [event.eventId, event]));
      const initialBatch = blockedBatchEventIds.length
        ? blockedBatchEventIds.map((id) => {
            const event = blockedEvents.get(id);
            if (!event) throw new StaleSyncError();
            return event;
          })
        : selectPushEventBatch(
            outbox,
            this.pushBatchSize,
            effectiveMaxBodyBytes,
            undefined,
            knownPosition,
          );
      const { batch: sentBatch, response: appendRes } = await this.pushWith413Split(
        initialBatch,
        (envelopes) => this.api.appendEvents(groupId, keys.accessToken, envelopes, knownPosition),
        tightenBodyBudget,
        undefined,
        knownPosition,
        blockedBatchEventIds.length === 0,
      );

      for (const accepted of appendRes.accepted) {
        assertPositionedEvent(accepted);
      }
      const committed = await this.storage.commitPushedEvents(
        groupId,
        sentBatch,
        appendRes.accepted,
        appendRes.lastActivityAt,
        undefined,
        historyGeneration,
        appendRes.limitReached,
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
    historyGeneration: number,
  ): Promise<void> {
    if (pulledCount === 0 || pulledMetadataPatch === null) {
      return;
    }

    if (highestPushedSeq > pulledMetadataSeq) {
      // A local push landed after the pulled metadata update; resolve the exact LWW
      // winner via the incremental projection without re-decrypting old confirmed events.
      await this.refreshCachedGroupMeta(groupId, historyGeneration);
    } else {
      await this.applyCachedGroupMetaPatch(groupId, pulledMetadataPatch, historyGeneration);
    }
  }

  private async finalizeExpiredGroup(
    groupId: string,
    historyGeneration: number,
    fallbackMetadataPatch: CachedGroupMetadataPatch | null = null,
  ): Promise<void> {
    const expired = await this.storage.markGroupExpiredAndClearOutbox(groupId, historyGeneration);
    if (!expired) {
      return;
    }
    this.projectionCache.delete(groupId);
    const expiredGeneration = expired.historyGeneration ?? historyGeneration + 1;
    const refreshed = await this.refreshCachedGroupMeta(groupId, expiredGeneration);
    if (!refreshed && fallbackMetadataPatch) {
      await this.applyCachedGroupMetaPatch(groupId, fallbackMetadataPatch, expiredGeneration);
    }
  }

  private async getValidatedKnownPosition(groupId: string): Promise<KnownPosition> {
    const position = await this.storage.getKnownPosition(groupId);
    if (!position) {
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }
    if (position.seq === 0) {
      return { seq: 0 };
    }
    if (!isValidSeqMark(position.seqMark)) {
      throw new ApiError(
        'http',
        409,
        'history_conflict',
        'The locally known server position cannot be verified.',
      );
    }
    return { seq: position.seq, seqMark: position.seqMark };
  }

  private async startHistoryRebuild(
    groupId: string,
    keys: GroupKeys,
    expectedGeneration: number,
  ): Promise<SyncOutcome> {
    const rebuild = await this.storage.beginHistoryRebuild(groupId, expectedGeneration);
    if (!rebuild) {
      const group = await this.storage.getGroup(groupId);
      if (group?.status === 'expired') {
        return { status: 'expired', groupStatus: 'expired' };
      }
      throw new StorageError('group_not_found', `Group ${groupId} does not exist`);
    }
    this.projectionCache.delete(groupId);
    this.publishGroupChanged(groupId);
    return this.runHistoryRebuild(groupId, keys, rebuild.generation);
  }

  private async runHistoryRebuild(
    groupId: string,
    keys: GroupKeys,
    generation: number,
  ): Promise<SyncOutcome> {
    try {
      const groupBeforeRebuild = await this.storage.getGroup(groupId);
      const previousLastSyncedSeq =
        groupBeforeRebuild?.rebuildPreviousLastSyncedSeq ?? groupBeforeRebuild?.lastSyncedSeq ?? 0;
      let lastError: ApiError | null = null;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const result = await this.rebuildGroupHistory(groupId, keys, generation);
          return {
            status: 'synced',
            groupStatus: 'active',
            pulledCount: result.pulledCount,
            pushedCount: 0,
            lastSyncedSeq: result.lastSyncedSeq,
            historyRebuilt: true,
            discardedOutboxCount: result.discardedOutboxCount,
            ...(result.skippedCorruptCount > 0
              ? { skippedCorruptCount: result.skippedCorruptCount }
              : {}),
          };
        } catch (error) {
          if (!(error instanceof ApiError)) {
            throw error;
          }
          if (error.isHistoryConflict) {
            lastError = error;
            continue;
          }
          if (error.isNotFound && previousLastSyncedSeq > 0) {
            await this.finalizeExpiredGroup(groupId, generation);
            return { status: 'expired', groupStatus: 'expired' };
          }
          return {
            status: 'offline_or_error',
            groupStatus: 'active',
            pendingCount: await this.storage.countOutboxEvents(groupId),
            error,
          };
        }
      }

      const error =
        lastError ??
        new ApiError(
          'http',
          409,
          'history_conflict',
          'The server history changed repeatedly while it was being rebuilt.',
        );
      return {
        status: 'offline_or_error',
        groupStatus: 'active',
        pendingCount: await this.storage.countOutboxEvents(groupId),
        error,
      };
    } finally {
      this.publishHistoryProgress(groupId, null);
    }
  }

  private async rebuildGroupHistory(
    groupId: string,
    keys: GroupKeys,
    generation: number,
  ): Promise<HistoryRebuildResult> {
    const stageId = this.generateId();
    return this.storage.withHistoryStage(stageId, groupId, async () => {
      const rebuildState = await this.storage.getGroup(groupId);
      if (
        !rebuildState ||
        !rebuildState.rebuildRequired ||
        (rebuildState.historyGeneration ?? 0) !== generation
      ) {
        throw new StaleSyncError();
      }

      const history = await this.downloadAndProjectHistory(groupId, keys, stageId);
      const {
        snapshot,
        lastSeqMark,
        lastActivityAt,
        limitReached,
        skippedCorruptCount,
        processedEvents,
      } = history;
      const lastSeq = history.lastSyncedSeq;

      const state = finalizeGroupProjection(snapshot, []);
      if (!state.initialized) {
        throw new Error('The group initialization event could not be rebuilt.');
      }

      const currentGroup = await this.storage.getGroup(groupId);
      if (
        !currentGroup ||
        (currentGroup.historyGeneration ?? 0) !== generation ||
        !currentGroup.rebuildRequired
      ) {
        throw new StaleSyncError();
      }
      const selfParticipantId =
        currentGroup.selfParticipantId &&
        state.activeParticipants.some(
          (participant) => participant.participantId === currentGroup.selfParticipantId,
        )
          ? currentGroup.selfParticipantId
          : null;

      const input: HistoryRebuildInput = {
        stageId,
        lastSyncedSeq: lastSeq,
        ...(lastSeqMark !== undefined ? { lastSeqMark } : {}),
        lastActivityAt,
        serverLimitReached: limitReached,
        cachedName: state.name,
        cachedCurrency: state.currencyCode,
        projection: { groupId, ...snapshot },
        selfParticipantId,
      };
      const completed = await this.storage.completeHistoryRebuild(groupId, generation, input);
      if (!completed) {
        throw new StaleSyncError();
      }

      this.projectionCache.set(groupId, {
        secret: completed.secret,
        historyGeneration: generation,
        snapshot,
      });
      return {
        pulledCount: processedEvents,
        lastSyncedSeq: completed.lastSyncedSeq,
        skippedCorruptCount,
        discardedOutboxCount: completed.historyResetDiscardedCount ?? 0,
      };
    });
  }

  private async handleSyncApiError(
    groupId: string,
    keys: GroupKeys,
    error: ApiError,
    currentStatus: SyncableGroupStatus,
    lastSyncedSeq: number,
    hasSeenInit: boolean,
    pulledMetadataPatch: CachedGroupMetadataPatch | null,
    historyGeneration: number,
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
            historyGeneration,
          );
          metadataPatch = mergeMetadataPatch(metadataPatch, finalPull.metadataPatch);
        } catch {
          // Best-effort final pull: still transition the rejected group to read-only
          // and clear its outbox even if the follow-up pull fails.
        }
      }

      await this.finalizeExpiredGroup(groupId, historyGeneration, metadataPatch);
      return { status: 'expired', groupStatus: 'expired' };
    }

    if (transition.action === 'mark_event_limit') {
      let finalPull: PullAllResult | undefined;
      if (transition.runFinalPull) {
        try {
          const latestGroup = await this.storage.getGroup(groupId);
          const pullAfterSeq = latestGroup
            ? Math.max(lastSyncedSeq, latestGroup.lastSyncedSeq)
            : lastSyncedSeq;
          finalPull = await this.pullAll(
            groupId,
            keys,
            pullAfterSeq,
            hasSeenInit || pullAfterSeq > 0,
            historyGeneration,
          );
        } catch (finalPullError) {
          if (finalPullError instanceof ApiError && finalPullError.isHistoryConflict) {
            return this.startHistoryRebuild(groupId, keys, historyGeneration);
          }
          if (finalPullError instanceof StaleSyncError) {
            throw finalPullError;
          }
          if (finalPullError instanceof ApiError) {
            if (finalPullError.isNotFound) {
              const latest = await this.storage.getGroup(groupId);
              return this.handleSyncApiError(
                groupId,
                keys,
                finalPullError,
                currentStatus,
                Math.max(lastSyncedSeq, latest?.lastSyncedSeq ?? 0),
                hasSeenInit,
                pulledMetadataPatch,
                historyGeneration,
              );
            }
            return {
              status: 'offline_or_error',
              groupStatus: currentStatus,
              pendingCount: await this.storage.countOutboxEvents(groupId),
              error: finalPullError,
            };
          }
          throw finalPullError;
        }
      }
      const latestGroup = await this.storage.getGroup(groupId);
      const pendingCount = await this.storage.countOutboxEvents(groupId);
      if (pendingCount > 0) {
        return { status: 'blocked', groupStatus: 'active', pendingCount, reason: 'event_limit' };
      }
      return {
        status: 'synced',
        groupStatus: 'active',
        pulledCount: finalPull?.pulledCount ?? 0,
        pushedCount: 0,
        lastSyncedSeq: latestGroup?.lastSyncedSeq ?? lastSyncedSeq,
        ...(finalPull?.skippedCorruptCount
          ? { skippedCorruptCount: finalPull.skippedCorruptCount }
          : {}),
      };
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
    historyGeneration: number,
  ): Promise<PullAllResult> {
    let afterSeq = initialAfterSeq;
    let pulledCount = 0;
    let skippedCorruptCount = 0;
    let metadataPatch: CachedGroupMetadataPatch | null = null;
    let metadataPatchSeq = 0;
    let hasSeenInit = initialHasSeenInit;
    let limitReached = false;

    while (true) {
      const knownPosition = await this.getValidatedKnownPosition(groupId);
      const page = await this.api.listEvents(
        groupId,
        keys.accessToken,
        afterSeq,
        this.pullLimit,
        knownPosition,
      );

      const orderedEvents = [...page.events].sort((a, b) => a.seq - b.seq);
      const candidates: StoredConfirmedEvent[] = [];
      let pageMaxSeq = afterSeq;

      for (const ev of orderedEvents) {
        assertPositionedEvent(ev);
        if (ev.seq > pageMaxSeq) {
          pageMaxSeq = ev.seq;
        }
        candidates.push({
          groupId,
          seq: ev.seq,
          seqMark: ev.seqMark,
          eventId: ev.eventId,
          v: ev.v,
          iv: ev.iv,
          payload: ev.payload,
        });
      }
      if (
        (orderedEvents.length === 0 && page.lastSeq > afterSeq) ||
        (!page.hasMore && page.lastSeq > pageMaxSeq)
      ) {
        throw new Error('The server returned an incomplete history page.');
      }

      const settled = await this.decryptBatchInChunks(keys, candidates);
      const storedBatch: StoredConfirmedEvent[] = [];

      for (const outcome of settled) {
        storedBatch.push(outcome.item);
        if (outcome.status === 'corrupt') {
          skippedCorruptCount += 1;
          continue;
        }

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
        historyGeneration,
        page.limitReached === true,
        knownPosition,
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
    knownPosition: KnownPosition = { seq: 0 },
    allowSplit = true,
  ): Promise<{ readonly batch: readonly StoredOutboxEvent[]; readonly response: T }> {
    let batch = initialBatch;

    while (true) {
      const envelopes = batch.map(toWireEnvelope);
      try {
        const response = await send(envelopes);
        return { batch, response };
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.isPayloadTooLarge &&
          batch.length > 1 &&
          allowSplit
        ) {
          onPayloadTooLarge(measurePushBodyBytes(envelopes, groupIdForMeasurement, knownPosition));
          batch = batch.slice(0, Math.floor(batch.length / 2));
          continue;
        }
        if (error instanceof ApiError && error.isEventLimitReached) {
          throw new BatchLimitError(error, batch);
        }
        throw error;
      }
    }
  }

  private async applyCachedGroupMetaPatch(
    groupId: string,
    patch: CachedGroupMetadataPatch,
    historyGeneration: number,
  ): Promise<void> {
    const group = await this.storage.getGroup(groupId);
    if (!group || group.rebuildRequired || (group.historyGeneration ?? 0) !== historyGeneration) {
      return;
    }

    const nextName = patch.cachedName ?? group.cachedName;
    const nextCurrency = patch.cachedCurrency ?? group.cachedCurrency;

    if (nextName !== group.cachedName || nextCurrency !== group.cachedCurrency) {
      const update: GroupMetadataPatch = {
        ...(nextName !== group.cachedName ? { cachedName: nextName } : {}),
        ...(nextCurrency !== group.cachedCurrency ? { cachedCurrency: nextCurrency } : {}),
      };
      await this.storage.updateGroupForHistory(groupId, historyGeneration, update);
    }
  }

  private async refreshCachedGroupMeta(
    groupId: string,
    historyGeneration: number,
  ): Promise<boolean> {
    const loaded = await this.loadGroupState(groupId);
    if (
      !loaded ||
      !loaded.state.initialized ||
      loaded.group.rebuildRequired ||
      (loaded.group.historyGeneration ?? 0) !== historyGeneration
    ) {
      return false;
    }

    if (
      loaded.state.name !== loaded.group.cachedName ||
      loaded.state.currencyCode !== loaded.group.cachedCurrency
    ) {
      await this.storage.updateGroupForHistory(groupId, historyGeneration, {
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
      legalUrl: parseSafeHttpUrl(meta.legal?.legalUrl),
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
