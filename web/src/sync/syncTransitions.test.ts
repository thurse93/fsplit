import { describe, expect, it } from 'vitest';
import { ApiError } from './index';
import { classifySyncApiError, type ClassifiableApiError } from './syncTransitions';

const NOT_FOUND: ClassifiableApiError = {
  isNotFound: true,
  isConflict: false,
  isEventLimitReached: false,
};

const CONFLICT: ClassifiableApiError = {
  isNotFound: false,
  isConflict: true,
  isEventLimitReached: false,
};

const EVENT_LIMIT_REACHED: ClassifiableApiError = {
  isNotFound: false,
  isConflict: true,
  isEventLimitReached: true,
};

const NETWORK_OR_5XX: ClassifiableApiError = {
  isNotFound: false,
  isConflict: false,
  isEventLimitReached: false,
};

describe('classifySyncApiError', () => {
  it('marks an active synced group expired without final pull on 404', () => {
    expect(classifySyncApiError(NOT_FOUND, { currentStatus: 'active', lastSyncedSeq: 1 })).toEqual({
      action: 'mark_expired',
      runFinalPull: false,
    });
  });

  it('treats 404 on an active group with lastSyncedSeq 0 as retryable error', () => {
    expect(classifySyncApiError(NOT_FOUND, { currentStatus: 'active', lastSyncedSeq: 0 })).toEqual({
      action: 'offline_or_error',
      groupStatus: 'active',
    });
  });

  it('distinguishes 409 group_event_limit_reached from other 409 conflicts', () => {
    const limitErr = new ApiError('http', 409, 'group_event_limit_reached', 'Limit reached');
    const conflictErr = new ApiError('http', 409, 'group_conflict', 'Conflict');
    const notFoundErr = new ApiError('http', 404, 'group_not_found', 'Not found');

    expect(limitErr.isEventLimitReached).toBe(true);
    expect(conflictErr.isEventLimitReached).toBe(false);
    expect(notFoundErr.isEventLimitReached).toBe(false);

    expect(classifySyncApiError(limitErr, { currentStatus: 'active', lastSyncedSeq: 10 })).toEqual({
      action: 'mark_event_limit',
      runFinalPull: true,
    });

    expect(
      classifySyncApiError(limitErr, { currentStatus: 'local_pending', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'conflict', groupStatus: 'local_pending' });

    expect(
      classifySyncApiError(notFoundErr, { currentStatus: 'active', lastSyncedSeq: 5 }),
    ).toEqual({ action: 'mark_expired', runFinalPull: false });

    expect(
      classifySyncApiError(notFoundErr, { currentStatus: 'active', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'offline_or_error', groupStatus: 'active' });
  });

  it('keeps an active group readable with final pull on 409 group_event_limit_reached', () => {
    expect(
      classifySyncApiError(EVENT_LIMIT_REACHED, { currentStatus: 'active', lastSyncedSeq: 10 }),
    ).toEqual({ action: 'mark_event_limit', runFinalPull: true });
  });

  it('keeps local_pending intact as conflict on 409 group_event_limit_reached', () => {
    expect(
      classifySyncApiError(EVENT_LIMIT_REACHED, {
        currentStatus: 'local_pending',
        lastSyncedSeq: 0,
      }),
    ).toEqual({ action: 'conflict', groupStatus: 'local_pending' });
  });

  it('classifies 409 conflict on local_pending as conflict', () => {
    expect(
      classifySyncApiError(CONFLICT, { currentStatus: 'local_pending', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'conflict', groupStatus: 'local_pending' });
  });

  it('keeps active group active on non-limit 409 or transient errors', () => {
    expect(classifySyncApiError(CONFLICT, { currentStatus: 'active', lastSyncedSeq: 3 })).toEqual({
      action: 'offline_or_error',
      groupStatus: 'active',
    });

    expect(
      classifySyncApiError(NETWORK_OR_5XX, { currentStatus: 'active', lastSyncedSeq: 3 }),
    ).toEqual({ action: 'offline_or_error', groupStatus: 'active' });

    expect(
      classifySyncApiError(NETWORK_OR_5XX, { currentStatus: 'local_pending', lastSyncedSeq: 0 }),
    ).toEqual({ action: 'offline_or_error', groupStatus: 'local_pending' });
  });
});
