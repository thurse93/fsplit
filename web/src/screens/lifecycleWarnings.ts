import type { GroupRecord } from '../storage/types';
import type { InstanceLimits } from '../sync/engine';

const EVENT_WARNING_REMAINING_PERCENT = 20;
const TTL_WARNING_REMAINING_PERCENT = 30;
const SECONDS_PER_DAY = 86_400;

export interface LifecycleWarning {
  readonly inactivity: boolean;
  readonly eventLimit: boolean;
}

/**
 * Returns which lifecycle limits an active group is approaching, or `null` when
 * there is nothing to warn about. Expired groups never warn.
 */
export function resolveLifecycleWarning(
  group: Pick<GroupRecord, 'status' | 'lastSyncedSeq' | 'lastActivityAt'>,
  limits: InstanceLimits,
  nowMs: number,
): LifecycleWarning | null {
  if (group.status === 'expired') {
    return null;
  }

  const { groupTtlDays, groupMaxEvents } = limits;

  let inactivity = false;
  if (groupTtlDays !== null && group.lastActivityAt !== null) {
    const ttl = groupTtlDays * SECONDS_PER_DAY;
    const remaining = group.lastActivityAt + ttl - nowMs / 1000;
    inactivity = remaining * 100 <= ttl * TTL_WARNING_REMAINING_PERCENT;
  }

  const eventLimit =
    groupMaxEvents !== null &&
    (groupMaxEvents - group.lastSyncedSeq) * 100 <=
      groupMaxEvents * EVENT_WARNING_REMAINING_PERCENT;

  return inactivity || eventLimit ? { inactivity, eventLimit } : null;
}
