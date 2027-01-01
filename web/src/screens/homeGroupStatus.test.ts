import { describe, expect, it } from 'vitest';
import { resolveHomeGroupStatus } from './homeGroupStatus';

describe('resolveHomeGroupStatus', () => {
  it('shows the event limit with and without pending changes', () => {
    expect(
      resolveHomeGroupStatus({ status: 'active', serverLimitReached: true, pendingCount: 2 }),
    ).toEqual({ kind: 'event_limit', count: 2 });
    expect(
      resolveHomeGroupStatus({ status: 'active', serverLimitReached: true, pendingCount: 0 }),
    ).toEqual({ kind: 'event_limit', count: 0 });
    expect(
      resolveHomeGroupStatus({ status: 'active', serverLimitReached: false, pendingCount: 0 }),
    ).toBeNull();
  });

  it('shows a blocked batch with its pending count on the overview', () => {
    expect(
      resolveHomeGroupStatus({
        status: 'active',
        pendingCount: 2,
        blockedBatchEventIds: ['a', 'b'],
      }),
    ).toEqual({ kind: 'batch_blocked', count: 2 });
  });

  it('returns null for synchronized active groups with no pending changes', () => {
    expect(resolveHomeGroupStatus({ status: 'active', pendingCount: 0 })).toBeNull();
  });

  it('shows pending count for active groups with unsynced outbox items', () => {
    expect(resolveHomeGroupStatus({ status: 'active', pendingCount: 3 })).toEqual({
      kind: 'pending_count',
      count: 3,
    });
  });

  it('shows local_only or local_pending_count for local_pending groups', () => {
    expect(resolveHomeGroupStatus({ status: 'local_pending', pendingCount: 0 })).toEqual({
      kind: 'local_only',
    });
    expect(resolveHomeGroupStatus({ status: 'local_pending', pendingCount: 4 })).toEqual({
      kind: 'local_pending_count',
      count: 4,
    });
  });

  it('always shows expired for expired groups regardless of pending count', () => {
    expect(resolveHomeGroupStatus({ status: 'expired', pendingCount: 0 })).toEqual({
      kind: 'expired',
    });
    expect(resolveHomeGroupStatus({ status: 'expired', pendingCount: 2 })).toEqual({
      kind: 'expired',
    });
  });
});
