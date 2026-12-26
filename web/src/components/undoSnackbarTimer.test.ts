import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUndoCountdown, UNDO_SNACKBAR_DURATION_MS } from './undoSnackbarTimer';

describe('createUndoCountdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('expires automatically after 8 seconds', () => {
    const onExpire = vi.fn();
    const countdown = createUndoCountdown({ onExpire });

    countdown.sync({ open: true, toastId: 1, paused: false });

    vi.advanceTimersByTime(UNDO_SNACKBAR_DURATION_MS - 1);
    expect(onExpire).not.toHaveBeenCalled();
    expect(countdown.getRemainingMs()).toBe(1);

    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(countdown.getRemainingMs()).toBe(0);

    countdown.dispose();
  });

  it('pauses on hover/focus and resumes with exact remaining time', () => {
    const onExpire = vi.fn();
    const countdown = createUndoCountdown({ onExpire });

    countdown.sync({ open: true, toastId: 1, paused: false });
    vi.advanceTimersByTime(3000);

    // Pause (e.g., hover or keyboard focus)
    countdown.sync({ open: true, toastId: 1, paused: true });
    expect(countdown.getRemainingMs()).toBe(5000);

    vi.advanceTimersByTime(20_000);
    expect(onExpire).not.toHaveBeenCalled();

    // Repeated paused sync (e.g., focus enters while still hovered) must not alter remaining time
    countdown.sync({ open: true, toastId: 1, paused: true });
    expect(countdown.getRemainingMs()).toBe(5000);

    // Resume
    countdown.sync({ open: true, toastId: 1, paused: false });
    vi.advanceTimersByTime(4999);
    expect(onExpire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);

    countdown.dispose();
  });

  it('resets the full 8-second timer when a new toast replaces the active slot', () => {
    const onExpire = vi.fn();
    const countdown = createUndoCountdown({ onExpire });

    countdown.sync({ open: true, toastId: 1, paused: false });
    vi.advanceTimersByTime(6000);
    expect(countdown.getRemainingMs()).toBe(2000);

    // Second delete replaces the single-slot snackbar
    countdown.sync({ open: true, toastId: 2, paused: false });
    expect(countdown.getRemainingMs()).toBe(UNDO_SNACKBAR_DURATION_MS);

    vi.advanceTimersByTime(UNDO_SNACKBAR_DURATION_MS - 1);
    expect(onExpire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);

    countdown.dispose();
  });

  it('does not restart or drift on redundant sync calls while running', () => {
    const onExpire = vi.fn();
    const countdown = createUndoCountdown({ onExpire });

    countdown.sync({ open: true, toastId: 1, paused: false });
    vi.advanceTimersByTime(4000);

    // Unrelated re-render with identical state
    countdown.sync({ open: true, toastId: 1, paused: false });

    vi.advanceTimersByTime(4000);
    expect(onExpire).toHaveBeenCalledTimes(1);

    countdown.dispose();
  });

  it('cancels pending expiration on close or dispose', () => {
    const onExpire = vi.fn();
    const countdown = createUndoCountdown({ onExpire });

    countdown.sync({ open: true, toastId: 1, paused: false });
    vi.advanceTimersByTime(4000);

    countdown.sync({ open: false, toastId: 1, paused: false });
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();

    // Reopening starts fresh, dispose cancels it cleanly
    countdown.sync({ open: true, toastId: 2, paused: false });
    countdown.dispose();
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});
