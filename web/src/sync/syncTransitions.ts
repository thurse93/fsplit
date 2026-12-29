import type { ApiError } from './apiClient';

export type SyncableGroupStatus = 'local_pending' | 'active';

export type ClassifiableApiError = Pick<ApiError, 'isNotFound' | 'isConflict'>;

export interface SyncErrorContext {
  readonly currentStatus: SyncableGroupStatus;
  readonly lastSyncedSeq: number;
}

export type SyncErrorTransition =
  | {
      readonly action: 'mark_expired';
    }
  | {
      readonly action: 'conflict';
      readonly groupStatus: 'local_pending';
    }
  | {
      readonly action: 'retryable_error';
      readonly groupStatus: SyncableGroupStatus;
    };

/**
 * Classifies an ApiError encountered during a sync cycle into a pure lifecycle transition.
 *
 * Rules:
 * - Active groups that have synced at least once (lastSyncedSeq > 0) transition permanently
 *   to `expired` on 404 (zombie-group protection).
 * - Never-synced active groups (lastSyncedSeq === 0, e.g. imported links whose creator is
 *   still offline in `local_pending`) remain retryable on 404.
 * - Conflicts (409) during initial creation (`local_pending`) surface as `conflict`.
 * - All other errors (413, 429, 5xx, network, timeout, etc.) remain retryable without
 *   altering the group's lifecycle status.
 */
export function classifySyncApiError(
  error: ClassifiableApiError,
  context: SyncErrorContext,
): SyncErrorTransition {
  if (error.isNotFound && context.currentStatus === 'active' && context.lastSyncedSeq > 0) {
    return { action: 'mark_expired' };
  }

  if (error.isConflict && context.currentStatus === 'local_pending') {
    return { action: 'conflict', groupStatus: 'local_pending' };
  }

  return {
    action: 'retryable_error',
    groupStatus: context.currentStatus,
  };
}
