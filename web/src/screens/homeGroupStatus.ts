import type { GroupSummary } from '../storage/types';

export type HomeGroupStatusDescriptor =
  | { readonly kind: 'local_only' }
  | { readonly kind: 'local_pending_count'; readonly count: number }
  | { readonly kind: 'pending_count'; readonly count: number }
  | { readonly kind: 'expired' };

/**
 * Resolves the optional status subline for a group row on the Home screen.
 * Synchronized active groups intentionally return null (status is only shown on deviation).
 */
export function resolveHomeGroupStatus(
  group: Pick<GroupSummary, 'status' | 'pendingCount'>,
): HomeGroupStatusDescriptor | null {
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
