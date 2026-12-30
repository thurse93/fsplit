import { describe, expect, it } from 'vitest';
import { resolveLifecycleWarning } from './lifecycleWarnings';

const DAY = 86_400;
const NOW_SECONDS = 2_000_000_000;
const limits = { groupTtlDays: 10, groupMaxEvents: 10 };

function resolve(
  remainingTtlSeconds: number,
  lastSyncedSeq: number,
  overrides: Partial<Parameters<typeof resolveLifecycleWarning>[0]> = {},
  configured: Parameters<typeof resolveLifecycleWarning>[1] = limits,
) {
  return resolveLifecycleWarning(
    {
      status: 'active',
      lastSyncedSeq,
      lastActivityAt: NOW_SECONDS - 10 * DAY + remainingTtlSeconds,
      ...overrides,
    },
    configured,
    NOW_SECONDS * 1000,
  );
}

describe('resolveLifecycleWarning', () => {
  it('stays silent above both thresholds', () => {
    expect(resolve(3 * DAY + 1, 7)).toBeNull();
  });

  it('warns at and below 30% remaining inactivity lifetime', () => {
    const expected = { inactivity: true, eventLimit: false };
    expect(resolve(3 * DAY, 1)).toEqual(expected);
    expect(resolve(DAY, 1)).toEqual(expected);
  });

  it('warns at and below 20% remaining event capacity', () => {
    const expected = { inactivity: false, eventLimit: true };
    expect(resolve(9 * DAY, 8)).toEqual(expected);
    expect(resolve(9 * DAY, 10)).toEqual(expected);
  });

  it('reports both limits together', () => {
    expect(resolve(DAY, 9)).toEqual({ inactivity: true, eventLimit: true });
  });

  it('ignores disabled limits', () => {
    expect(resolve(DAY, 9, {}, { groupTtlDays: null, groupMaxEvents: null })).toBeNull();
  });

  it('does not warn about inactivity before the server has seen the group', () => {
    expect(resolve(DAY, 0, { status: 'local_pending', lastActivityAt: null })).toBeNull();
  });

  it('never warns for expired groups', () => {
    expect(resolve(DAY, 10, { status: 'expired' })).toBeNull();
  });
});
