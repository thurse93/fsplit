import type { StoredGroupStatus } from '../storage/types';

export type ShareGroupNotice =
  | { readonly kind: 'local_pending' }
  | { readonly kind: 'active_pending'; readonly pendingCount: number }
  | { readonly kind: 'expired' };

/**
 * Determines which status transparency banner should be shown at the top of the Share dialog.
 */
export function resolveShareGroupNotice(
  status: StoredGroupStatus,
  pendingCount: number,
): ShareGroupNotice | null {
  if (status === 'expired') {
    return { kind: 'expired' };
  }
  if (status === 'local_pending') {
    return { kind: 'local_pending' };
  }
  if (pendingCount > 0) {
    return { kind: 'active_pending', pendingCount };
  }
  return null;
}

/**
 * QR codes are hidden for expired groups because the server link no longer exists.
 */
export function shouldShowShareQrCode(status: StoredGroupStatus): boolean {
  return status !== 'expired';
}

/**
 * Returns true when a Web Share API rejection was caused by user cancellation
 * rather than an actual failure.
 */
export function isShareAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { readonly name: unknown }).name === 'AbortError'
  );
}
