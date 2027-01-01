import { describe, expect, it } from 'vitest';
import type { Participant } from '../domain';
import {
  formatEntryDate,
  formatGroupMoney,
  formatParticipantLabel,
  formatSignedGroupMoney,
  needsIdentitySelection,
  resolveExpenseSplitHint,
  resolveGroupHeaderStatus,
} from './groupViewModel';

const ACTIVE_PARTICIPANTS: readonly Participant[] = [
  { participantId: 'p1', name: 'Alex', deleted: false },
  { participantId: 'p2', name: 'Sam', deleted: false },
  { participantId: 'p3', name: 'Robin', deleted: false },
];

describe('needsIdentitySelection', () => {
  it('returns true when active group has no selfParticipantId', () => {
    expect(
      needsIdentitySelection(
        { status: 'active', selfParticipantId: undefined },
        { initialized: true, activeParticipants: ACTIVE_PARTICIPANTS },
      ),
    ).toBe(true);
  });

  it('returns false when selfParticipantId matches an active participant', () => {
    expect(
      needsIdentitySelection(
        { status: 'active', selfParticipantId: 'p2' },
        { initialized: true, activeParticipants: ACTIVE_PARTICIPANTS },
      ),
    ).toBe(false);
  });

  it('returns true when selfParticipantId was deleted remotely', () => {
    expect(
      needsIdentitySelection(
        { status: 'active', selfParticipantId: 'p-deleted' },
        { initialized: true, activeParticipants: ACTIVE_PARTICIPANTS },
      ),
    ).toBe(true);
  });

  it('returns false for expired groups even without selfParticipantId', () => {
    expect(
      needsIdentitySelection(
        { status: 'expired', selfParticipantId: undefined },
        { initialized: true, activeParticipants: ACTIVE_PARTICIPANTS },
      ),
    ).toBe(false);
  });

  it('returns false when state is not yet initialized', () => {
    expect(
      needsIdentitySelection(
        { status: 'local_pending', selfParticipantId: undefined },
        { initialized: false, activeParticipants: [] },
      ),
    ).toBe(false);
  });
});

describe('resolveGroupHeaderStatus', () => {
  it('shows a failed final pull instead of hiding it behind the limit status', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        serverLimitReached: true,
        blockedBatchEventIds: ['a'],
        pendingCount: 1,
        syncing: false,
        lastOutcome: { status: 'offline_or_error' },
        operationFailed: false,
      }),
    ).toEqual({ kind: 'offline', pendingCount: 1, tappable: true });
  });

  it('retains the pending count alongside the event limit', () => {
    const base = {
      groupStatus: 'active' as const,
      serverLimitReached: true,
      syncing: false,
      lastOutcome: null,
      operationFailed: false,
    };
    expect(resolveGroupHeaderStatus({ ...base, pendingCount: 2 })).toEqual({
      kind: 'event_limit',
      pendingCount: 2,
      tappable: true,
    });
    expect(resolveGroupHeaderStatus({ ...base, pendingCount: 0 })).toEqual({
      kind: 'event_limit',
      pendingCount: 0,
      tappable: true,
    });
    expect(
      resolveGroupHeaderStatus({ ...base, serverLimitReached: false, pendingCount: 0 }),
    ).toEqual({
      kind: 'synced',
      tappable: true,
    });
  });

  it('shows a retained batch as blocked rather than synced', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 2,
        blockedBatchEventIds: ['a', 'b'],
        syncing: false,
        lastOutcome: { status: 'blocked' },
        operationFailed: false,
      }),
    ).toEqual({ kind: 'batch_blocked', pendingCount: 2, tappable: true });
  });

  it('returns expired and non-tappable for expired groups', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'expired',
        pendingCount: 0,
        syncing: true,
        lastOutcome: null,
        operationFailed: false,
      }),
    ).toEqual({ kind: 'expired', tappable: false });
  });

  it('returns syncing when a sync pass is running', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 2,
        syncing: true,
        lastOutcome: null,
        operationFailed: false,
      }),
    ).toEqual({ kind: 'syncing', tappable: false });
  });

  it('distinguishes local_pending online vs offline', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'local_pending',
        pendingCount: 3,
        syncing: false,
        lastOutcome: null,
        operationFailed: false,
      }),
    ).toEqual({ kind: 'local_pending', pendingCount: 3, tappable: true });

    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'local_pending',
        pendingCount: 3,
        syncing: false,
        lastOutcome: { status: 'offline_or_error' },
        operationFailed: false,
      }),
    ).toEqual({ kind: 'local_pending_offline', pendingCount: 3, tappable: true });
  });

  it('returns failed instead of synced after an unexpected operation error', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 2,
        syncing: false,
        lastOutcome: { status: 'synced' },
        operationFailed: true,
      }),
    ).toEqual({ kind: 'failed', pendingCount: 2, tappable: true });
  });

  it('returns offline, pending, conflict, and synced accurately for active groups', () => {
    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'local_pending',
        pendingCount: 2,
        syncing: false,
        lastOutcome: { status: 'conflict' },
        operationFailed: false,
      }),
    ).toEqual({ kind: 'conflict', tappable: true });

    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 1,
        syncing: false,
        lastOutcome: { status: 'offline_or_error' },
        operationFailed: false,
      }),
    ).toEqual({ kind: 'offline', pendingCount: 1, tappable: true });

    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 2,
        syncing: false,
        lastOutcome: null,
        operationFailed: false,
      }),
    ).toEqual({ kind: 'pending', pendingCount: 2, tappable: true });

    expect(
      resolveGroupHeaderStatus({
        groupStatus: 'active',
        pendingCount: 0,
        syncing: false,
        lastOutcome: null,
        operationFailed: false,
      }),
    ).toEqual({ kind: 'synced', tappable: true });
  });
});

describe('resolveExpenseSplitHint', () => {
  const activeIds = new Set(['p1', 'p2', 'p3']);

  it('returns null for equal split across all active participants', () => {
    expect(
      resolveExpenseSplitHint(
        {
          split: {
            mode: 'equal',
            participants: [
              { participantId: 'p1' },
              { participantId: 'p2' },
              { participantId: 'p3' },
            ],
          },
        },
        activeIds,
      ),
    ).toBeNull();
  });

  it('returns subset hint when equal split covers a strict subset of active participants', () => {
    expect(
      resolveExpenseSplitHint(
        {
          split: {
            mode: 'equal',
            participants: [{ participantId: 'p1' }, { participantId: 'p3' }],
          },
        },
        activeIds,
      ),
    ).toEqual({ kind: 'subset', included: 2, total: 3 });
  });

  it('returns custom_count when equal split includes a deleted participant', () => {
    expect(
      resolveExpenseSplitHint(
        {
          split: {
            mode: 'equal',
            participants: [{ participantId: 'p1' }, { participantId: 'p-deleted' }],
          },
        },
        activeIds,
      ),
    ).toEqual({ kind: 'custom_count', count: 2 });
  });

  it('returns unequal for exact and shares splits', () => {
    expect(
      resolveExpenseSplitHint(
        {
          split: {
            mode: 'exact',
            participants: [{ participantId: 'p1', amount: 1000 }],
          },
        },
        activeIds,
      ),
    ).toEqual({ kind: 'unequal' });

    expect(
      resolveExpenseSplitHint(
        {
          split: {
            mode: 'shares',
            participants: [
              { participantId: 'p1', shares: 2 },
              { participantId: 'p2', shares: 1 },
            ],
          },
        },
        activeIds,
      ),
    ).toEqual({ kind: 'unequal' });
  });
});

describe('formatting helpers', () => {
  it('formats participant labels with deleted fallback', () => {
    const map = new Map<string, Participant>([
      ['p1', { participantId: 'p1', name: 'Alex', deleted: false }],
      ['p2', { participantId: 'p2', name: 'Sam', deleted: true }],
    ]);

    expect(formatParticipantLabel('p1', map, 'entfernt', 'Unbekannt')).toBe('Alex');
    expect(formatParticipantLabel('p2', map, 'entfernt', 'Unbekannt')).toBe('Sam (entfernt)');
    expect(formatParticipantLabel('p9', map, 'entfernt', 'Unbekannt')).toBe('Unbekannt');
  });

  it('formats YYYY-MM-DD dates without timezone shift and preserves invalid strings', () => {
    const formattedDe = formatEntryDate('2026-07-01', 'de');
    expect(formattedDe).toContain('2026');
    expect(formattedDe).toContain('1');

    expect(formatEntryDate('not-a-date', 'en')).toBe('not-a-date');
    expect(formatEntryDate('2026-02-31', 'en')).toBe('2026-02-31');
  });

  it('formats unsigned and explicitly signed balances', () => {
    expect(formatGroupMoney(1250, 'EUR', 2, 'en')).toContain('12.50');
    expect(formatGroupMoney(500, 'JPY', 0, 'en')).toContain('500');

    expect(formatSignedGroupMoney(0, 'EUR', 2, 'en')).not.toMatch(/^[+\u2212]/);
    expect(formatSignedGroupMoney(1250, 'EUR', 2, 'en').startsWith('+')).toBe(true);
    expect(formatSignedGroupMoney(-1250, 'EUR', 2, 'en').startsWith('\u2212')).toBe(true);
  });
});
