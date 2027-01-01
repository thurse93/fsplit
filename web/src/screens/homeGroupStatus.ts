import type { GroupSummary } from '../storage/types';

export type HomeGroupStatusDescriptor =
  | { readonly kind: 'local_only' }
  | { readonly kind: 'local_pending_count'; readonly count: number }
  | { readonly kind: 'pending_count'; readonly count: number }
  | { readonly kind: 'expired' }
  | { readonly kind: 'event_limit'; readonly count: number }
  | { readonly kind: 'batch_blocked'; readonly count: number }
  | { readonly kind: 'rebuilding' };

/**
 * Resolves the optional status subline for a group row on the Home screen.
 * Synchronized active groups intentionally return null (status is only shown on deviation).
 */
export function resolveHomeGroupStatus(
  group: Pick<
    GroupSummary,
    'status' | 'pendingCount' | 'serverLimitReached' | 'rebuildRequired' | 'blockedBatchEventIds'
  >,
): HomeGroupStatusDescriptor | null {
  if (group.rebuildRequired) {
    return { kind: 'rebuilding' };
  }
  if (group.serverLimitReached) {
    return { kind: 'event_limit', count: group.pendingCount };
  }
  if (group.blockedBatchEventIds?.length && group.pendingCount > 0) {
    return { kind: 'batch_blocked', count: group.pendingCount };
  }
  switch (group.status) {
    case 'expired':
      return { kind: 'expired' };
    case 'local_pending':
      return group.pendingCount > 0
        ? { kind: 'local_pending_count', count: group.pendingCount }
        : { kind: 'local_only' };
    case 'active':
      return group.pendingCount > 0 ? { kind: 'pending_count', count: group.pendingCount } : null;
  }
}
