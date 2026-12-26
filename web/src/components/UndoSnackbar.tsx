import { useEffect, useRef, useState } from 'preact/hooks';
import {
  createUndoCountdown,
  UNDO_SNACKBAR_DURATION_MS,
  type UndoCountdownController,
} from './undoSnackbarTimer';

export { UNDO_SNACKBAR_DURATION_MS };

export interface UndoSnackbarProps {
  readonly open: boolean;
  /** Monotonic id per toast so replacing an active toast resets the countdown. */
  readonly toastId: number;
  readonly message: string;
  readonly undoLabel: string;
  readonly dismissAriaLabel: string;
  readonly durationMs?: number;
  /** Places the snackbar above the floating action button when visible. */
  readonly hasFab?: boolean;
  readonly onUndo: () => Promise<void> | void;
  readonly onDismiss: () => void;
}

/**
 * Single-slot floating undo snackbar (8s timeout, pauses on hover or keyboard focus).
 * Uses bubbling focusin/focusout events so Preact reliably detects focus inside buttons.
 */
export function UndoSnackbar({
  open,
  toastId,
  message,
  undoLabel,
  dismissAriaLabel,
  durationMs = UNDO_SNACKBAR_DURATION_MS,
  hasFab = false,
  onUndo,
  onDismiss,
}: UndoSnackbarProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const controllerRef = useRef<UndoCountdownController | null>(null);

  useEffect(() => {
    const controller = createUndoCountdown({
      durationMs,
      onExpire: () => onDismissRef.current(),
    });
    controllerRef.current = controller;

    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [durationMs]);

  useEffect(() => {
    setUndoing(false);
    if (!open) {
      setHovered(false);
      setFocused(false);
    }
  }, [open, toastId]);

  useEffect(() => {
    controllerRef.current?.sync({
      open,
      toastId,
      paused: hovered || focused || undoing,
    });
  }, [open, toastId, hovered, focused, undoing, durationMs]);

  if (!open) {
    return null;
  }

  const handleUndoClick = async () => {
    if (undoing) {
      return;
    }
    setUndoing(true);
    try {
      await onUndo();
    } catch {
      setUndoing(false);
    }
  };

  return (
    <div
      class={`pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 transition-[bottom] duration-150 ${
        hasFab
          ? 'bottom-[calc(env(safe-area-inset-bottom)+5.5rem)]'
          : 'bottom-[calc(env(safe-area-inset-bottom)+1rem)]'
      }`}
    >
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocusIn={() => setFocused(true)}
        onFocusOut={(event) => {
          const nextTarget = event.relatedTarget as Node | null;
          if (!event.currentTarget.contains(nextTarget)) {
            setFocused(false);
          }
        }}
        class="pointer-events-auto flex w-full max-w-[calc(32rem-2rem)] items-center justify-between gap-2 rounded-2xl bg-zinc-900 py-1.5 ps-4 pe-1.5 text-sm text-zinc-50 shadow-lg ring-1 ring-zinc-800 dark:bg-zinc-800 dark:ring-zinc-700"
      >
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          class="min-w-0 flex-1 truncate font-medium"
        >
          {message}
        </span>

        <div class="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={undoing}
            onClick={() => void handleUndoClick()}
            class="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-semibold text-emerald-400 transition-colors hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 disabled:opacity-50 dark:hover:bg-zinc-700"
          >
            {undoLabel}
          </button>

          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissAriaLabel}
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 dark:hover:bg-zinc-700"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="size-4"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
