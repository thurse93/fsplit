export const UNDO_SNACKBAR_DURATION_MS = 8000;

export interface UndoCountdownOptions {
  readonly durationMs?: number;
  readonly onExpire: () => void;
  readonly now?: () => number;
}

export interface UndoCountdownState {
  readonly open: boolean;
  /** Monotonic id per toast so replacing an active toast resets the full countdown. */
  readonly toastId: number;
  readonly paused: boolean;
}

export interface UndoCountdownController {
  /** Synchronizes open, toastId, and paused state without restarting running timers. */
  sync(next: UndoCountdownState): void;
  /** Returns remaining milliseconds before expiration. */
  getRemainingMs(): number;
  /** Cancels any pending timer without triggering onExpire. */
  dispose(): void;
}

/**
 * Pure countdown controller for the single-slot UndoSnackbar.
 * Supports pause/resume without drift and resets on toast replacement.
 */
export function createUndoCountdown(options: UndoCountdownOptions): UndoCountdownController {
  const durationMs = options.durationMs ?? UNDO_SNACKBAR_DURATION_MS;
  const now = options.now ?? (() => Date.now());

  let remainingMs = durationMs;
  let wasOpen = false;
  let activeToastId: number | null = null;
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let startedAt: number | null = null;

  const clearTimer = (consumeElapsed: boolean): void => {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
      timer = null;
    }
    if (consumeElapsed && startedAt !== null) {
      const elapsed = Math.max(0, now() - startedAt);
      remainingMs = Math.max(0, remainingMs - elapsed);
    }
    startedAt = null;
  };

  const startTimer = (): void => {
    if (timer !== null) {
      return;
    }
    if (remainingMs <= 0) {
      options.onExpire();
      return;
    }
    startedAt = now();
    timer = globalThis.setTimeout(() => {
      timer = null;
      startedAt = null;
      remainingMs = 0;
      options.onExpire();
    }, remainingMs);
  };

  return {
    sync(next: UndoCountdownState): void {
      if (!next.open) {
        clearTimer(false);
        wasOpen = false;
        activeToastId = null;
        remainingMs = durationMs;
        return;
      }

      if (!wasOpen || activeToastId !== next.toastId) {
        clearTimer(false);
        wasOpen = true;
        activeToastId = next.toastId;
        remainingMs = durationMs;
      }

      if (next.paused) {
        clearTimer(true);
      } else {
        startTimer();
      }
    },

    getRemainingMs(): number {
      if (startedAt === null) {
        return remainingMs;
      }
      return Math.max(0, remainingMs - Math.max(0, now() - startedAt));
    },

    dispose(): void {
      clearTimer(false);
      wasOpen = false;
      activeToastId = null;
    },
  };
}
