import type { ApiError } from './apiClient';

export type SyncableGroupStatus = 'local_pending' | 'active';

export type ClassifiableApiError = Pick<
  ApiError,
  'isNotFound' | 'isConflict' | 'isEventLimitReached'
>;

export interface SyncApiErrorContext {
  readonly currentStatus: SyncableGroupStatus;
  readonly lastSyncedSeq: number;
}

export type SyncApiErrorTransition =
  | {
      readonly action: 'mark_expired';
      readonly runFinalPull: boolean;
    }
  | {
      readonly action: 'mark_event_limit';
      readonly runFinalPull: boolean;
    }
  | {
      readonly action: 'conflict';
      readonly groupStatus: 'local_pending';
    }
  | {
      readonly action: 'offline_or_error';
      readonly groupStatus: SyncableGroupStatus;
    };

/**
 * Pure classification of API errors raised during a sync cycle into the resulting
 * group lifecycle transition.
 */
export function classifySyncApiError(
  error: ClassifiableApiError,
  context: SyncApiErrorContext,
): SyncApiErrorTransition {
  if (error.isEventLimitReached) {
    if (context.currentStatus === 'active') {
      return { action: 'mark_event_limit', runFinalPull: true };
    }
    // Protect local_pending groups from data loss: keep local state and outbox intact.
    return { action: 'conflict', groupStatus: 'local_pending' };
  }

  if (error.isNotFound && context.currentStatus === 'active' && context.lastSyncedSeq > 0) {
    return { action: 'mark_expired', runFinalPull: false };
  }

  if (error.isConflict && context.currentStatus === 'local_pending') {
    return { action: 'conflict', groupStatus: 'local_pending' };
  }

  return {
    action: 'offline_or_error',
    groupStatus: context.currentStatus,
  };
}
