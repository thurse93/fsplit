import { describe, expect, it } from 'vitest';
import {
  isShareAbortError,
  resolveShareGroupNotice,
  shouldShowShareQrCode,
} from './shareGroupViewModel';

describe('shareGroupViewModel', () => {
  it('resolves status-dependent transparency notices across all lifecycle states', () => {
    expect(resolveShareGroupNotice('active', 0)).toBeNull();
    expect(resolveShareGroupNotice('active', 3)).toEqual({
      kind: 'active_pending',
      pendingCount: 3,
    });
    expect(resolveShareGroupNotice('local_pending', 0)).toEqual({ kind: 'local_pending' });
    expect(resolveShareGroupNotice('local_pending', 2)).toEqual({ kind: 'local_pending' });
    expect(resolveShareGroupNotice('expired', 0)).toEqual({ kind: 'expired' });
  });

  it('hides the QR code only when the group is expired', () => {
    expect(shouldShowShareQrCode('local_pending')).toBe(true);
    expect(shouldShowShareQrCode('active')).toBe(true);
    expect(shouldShowShareQrCode('expired')).toBe(false);
  });

  it('identifies AbortError from Web Share cancellations', () => {
    const abortErr = new DOMException('Share canceled', 'AbortError');
    expect(isShareAbortError(abortErr)).toBe(true);
    expect(isShareAbortError({ name: 'AbortError' })).toBe(true);
    expect(isShareAbortError(new Error('NotAllowedError'))).toBe(false);
    expect(isShareAbortError(null)).toBe(false);
  });
});
