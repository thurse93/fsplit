import { describe, expect, it } from 'vitest';
import {
  classifySyncApiError,
  type ClassifiableApiError,
  type SyncableGroupStatus,
} from './syncTransitions';

interface ErrorFixture {
  readonly label: string;
  readonly error: ClassifiableApiError;
}

const NOT_FOUND_ERROR: ErrorFixture = {
  label: '404 Not Found',
  error: { isNotFound: true, isConflict: false },
};

const CONFLICT_ERROR: ErrorFixture = {
  label: '409 Conflict',
  error: { isNotFound: false, isConflict: true },
};

const RETRYABLE_ERRORS: readonly ErrorFixture[] = [
  { label: '413 Payload Too Large', error: { isNotFound: false, isConflict: false } },
  { label: '429 Too Many Requests', error: { isNotFound: false, isConflict: false } },
  { label: '500 Internal Server Error', error: { isNotFound: false, isConflict: false } },
  { label: '503 Service Unavailable', error: { isNotFound: false, isConflict: false } },
  { label: 'network failure', error: { isNotFound: false, isConflict: false } },
  { label: 'request timeout', error: { isNotFound: false, isConflict: false } },
];

describe('classifySyncApiError', () => {
  describe('404 Not Found', () => {
    it('marks an active group with lastSyncedSeq > 0 as expired', () => {
      expect(
        classifySyncApiError(NOT_FOUND_ERROR.error, {
          currentStatus: 'active',
          lastSyncedSeq: 1,
        }),
      ).toEqual({ action: 'mark_expired' });

      expect(
        classifySyncApiError(NOT_FOUND_ERROR.error, {
          currentStatus: 'active',
          lastSyncedSeq: 42,
        }),
      ).toEqual({ action: 'mark_expired' });
    });

    it('keeps a never-synced active group (lastSyncedSeq === 0) retryable', () => {
      expect(
        classifySyncApiError(NOT_FOUND_ERROR.error, {
          currentStatus: 'active',
          lastSyncedSeq: 0,
        }),
      ).toEqual({ action: 'retryable_error', groupStatus: 'active' });
    });

    it.each([0, 5])('keeps local_pending retryable on 404 (lastSyncedSeq=%i)', (lastSyncedSeq) => {
      expect(
        classifySyncApiError(NOT_FOUND_ERROR.error, {
          currentStatus: 'local_pending',
          lastSyncedSeq,
        }),
      ).toEqual({ action: 'retryable_error', groupStatus: 'local_pending' });
    });
  });

  describe('409 Conflict', () => {
    it.each([0, 3])('returns conflict for local_pending (lastSyncedSeq=%i)', (lastSyncedSeq) => {
      expect(
        classifySyncApiError(CONFLICT_ERROR.error, {
          currentStatus: 'local_pending',
          lastSyncedSeq,
        }),
      ).toEqual({ action: 'conflict', groupStatus: 'local_pending' });
    });

    it.each([0, 10])(
      'treats conflict on active group as retryable_error (lastSyncedSeq=%i)',
      (lastSyncedSeq) => {
        expect(
          classifySyncApiError(CONFLICT_ERROR.error, {
            currentStatus: 'active',
            lastSyncedSeq,
          }),
        ).toEqual({ action: 'retryable_error', groupStatus: 'active' });
      },
    );
  });

  describe('retryable transport and HTTP errors (413, 429, 5xx, network, timeout)', () => {
    const statuses: readonly SyncableGroupStatus[] = ['local_pending', 'active'];
    const seqs: readonly number[] = [0, 1, 25];

    for (const fixture of RETRYABLE_ERRORS) {
      for (const currentStatus of statuses) {
        for (const lastSyncedSeq of seqs) {
          it(`returns retryable_error for ${fixture.label} when ${currentStatus} (lastSyncedSeq=${lastSyncedSeq})`, () => {
            expect(
              classifySyncApiError(fixture.error, {
                currentStatus,
                lastSyncedSeq,
              }),
            ).toEqual({ action: 'retryable_error', groupStatus: currentStatus });
          });
        }
      }
    }
  });
});
