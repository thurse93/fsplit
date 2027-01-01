import type { EncryptedEventEnvelope } from '../crypto';
import type { GroupProjectionSnapshot } from '../domain';

export const DB_NAME = 'fsplit_db';
export const DB_VERSION = 2;

export type StoredGroupStatus = 'local_pending' | 'active' | 'expired';

export interface GroupRecord {
  readonly groupId: string;
  readonly secret: string;
  readonly status: StoredGroupStatus;
  readonly lastSyncedSeq: number;
  readonly knownSeq?: number;
  readonly knownSeqMark?: string;
  readonly historyGeneration?: number;
  readonly rebuildRequired?: boolean;
  readonly rebuildPreviousLastSyncedSeq?: number;
  readonly serverLimitReached?: boolean;
  readonly blockedBatchEventIds?: readonly string[];
  readonly historyResetDiscardedCount?: number;
  /** Server-reported last write in Unix seconds; `null` until first seen from the server. */
  readonly lastActivityAt: number | null;
  readonly cachedName: string;
  readonly cachedCurrency: string;
  readonly lastOpenedAt: number;
  readonly selfParticipantId?: string;
}

export interface GroupSummary extends GroupRecord {
  readonly pendingCount: number;
}

export interface GroupMetadataPatch {
  readonly status?: StoredGroupStatus;
  readonly lastSyncedSeq?: number;
  readonly lastActivityAt?: number;
  readonly serverLimitReached?: boolean;
  readonly cachedName?: string;
  readonly cachedCurrency?: string;
  readonly lastOpenedAt?: number;
  readonly selfParticipantId?: string | null;
}

export interface StoredConfirmedEvent extends EncryptedEventEnvelope {
  readonly groupId: string;
  readonly seq: number;
  readonly seqMark: string;
}

export interface StoredStagedEvent extends StoredConfirmedEvent {
  readonly stageId: string;
}

export interface StoredStageMarker {
  readonly kind: 'stage';
  readonly stageId: string;
  readonly groupId: string;
  readonly seq: 0;
  readonly invalidated: boolean;
}

export interface StoredOutboxEvent extends EncryptedEventEnvelope {
  readonly groupId: string;
  readonly localOrder: number;
}

export interface StoredGroupProjection extends GroupProjectionSnapshot {
  readonly groupId: string;
}

export interface AcceptedServerEvent {
  readonly eventId: string;
  readonly seq: number;
  readonly seqMark: string;
}

export type AppStateKey =
  'locale' | 'dismissedAnnouncementId' | 'popularCurrencies' | 'instanceLimits';

export interface AppStateRecord {
  readonly key: AppStateKey;
  readonly value: string;
}

export type StorageErrorCode =
  | 'group_not_found'
  | 'group_already_exists'
  | 'group_expired'
  | 'group_read_only'
  | 'staging_unsupported';

/**
 * Typed error raised by the local IndexedDB storage layer.
 */
export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, message: string) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export const LINKS_EXPORT_FORMAT = 'fsplit-links' as const;
export const LINKS_EXPORT_VERSION = 1 as const;

export interface ExportedGroupLink {
  readonly name: string;
  readonly v: typeof LINKS_EXPORT_VERSION;
  readonly secret: string;
  readonly selfParticipantId?: string;
}

export interface LinksExportPayload {
  readonly format: typeof LINKS_EXPORT_FORMAT;
  readonly version: typeof LINKS_EXPORT_VERSION;
  readonly origin: string;
  readonly exportedAt: string;
  readonly groups: readonly ExportedGroupLink[];
}

export type LinksImportErrorCode =
  | 'invalid_json'
  | 'invalid_format'
  | 'unsupported_version'
  | 'invalid_origin'
  | 'origin_mismatch'
  | 'invalid_groups'
  | 'storage_error';

export type LinksImportValidationResult =
  | {
      readonly ok: true;
      readonly payload: LinksExportPayload;
    }
  | {
      readonly ok: false;
      readonly code: LinksImportErrorCode;
      readonly message: string;
      readonly importOrigin?: string;
      readonly expectedOrigin?: string;
    };

export type LinksImportExecutionResult =
  | {
      readonly ok: true;
      readonly importedGroupIds: readonly string[];
      readonly importedCount: number;
      readonly skippedCount: number;
    }
  | {
      readonly ok: false;
      readonly code: LinksImportErrorCode;
      readonly message: string;
      readonly importOrigin?: string;
      readonly expectedOrigin?: string;
    };
