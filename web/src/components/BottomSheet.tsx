import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { useI18n } from '../i18n';
import { CloseIcon } from './Icons';

export interface BottomSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Optional override for Escape handling (defaults to `onClose`). */
  readonly onEscape?: () => void;
  /** Suspends keyboard trapping and backdrop dismissal while a nested modal dialog is open above this sheet. */
  readonly suspended?: boolean;
  readonly title: string;
  /** Optional leading control rendered before the sheet title (e.g. drill-in back button). */
  readonly headerStart?: ComponentChildren;
  /** Optional fixed sub-header rendered between the header and scrollable body. */
  readonly subHeader?: ComponentChildren;
  /** Optional element to receive initial focus when the sheet opens. */
  readonly initialFocusRef?: { readonly current: HTMLElement | null };
  /** Optional ref attached to the scrollable body container. */
  readonly bodyRef?: { current: HTMLDivElement | null };
  /** Keeps a steady tall sheet height so dynamic filter lists do not jump vertically. */
  readonly fullHeight?: boolean;
  readonly footer?: ComponentChildren;
  readonly children: ComponentChildren;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Accessible mobile-first modal bottom sheet with dvh sizing, Escape handling,
 * keyboard focus trap, and focus restoration on close.
 */
export function BottomSheet({
  open,
  onClose,
  onEscape,
  suspended = false,
  title,
  headerStart,
  subHeader,
  initialFocusRef,
  bodyRef,
  fullHeight = false,
  footer,
  children,
}: BottomSheetProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onEscapeRef = useRef(onEscape ?? onClose);
  onEscapeRef.current = onEscape ?? onClose;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const dialogEl = dialogRef.current;
    const preferredTarget = initialFocusRef?.current;
    if (preferredTarget) {
      preferredTarget.focus();
    } else if (dialogEl) {
      const focusables = dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const firstFocusable = focusables[0];
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        dialogEl.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (suspendedRef.current) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current();
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current) {
        return;
      }

      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (!first || !last) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const active = document.activeElement;
      if (!dialogRef.current.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open, initialFocusRef]);

  if (!open) {
    return null;
  }

  return (
    <div
      aria-hidden={suspended ? 'true' : undefined}
      class="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-[1px]"
      onClick={(event) => {
        if (!suspended && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        class={`flex w-full max-w-lg flex-col rounded-t-2xl border-t border-zinc-200 bg-white shadow-2xl outline-none sm:border-x dark:border-zinc-800 dark:bg-zinc-900 ${
          fullHeight ? 'h-[min(85dvh,42rem)] max-h-[90dvh]' : 'max-h-[90dvh]'
        }`}
      >
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 px-4 py-3 dark:border-zinc-800">
          <div class="flex min-w-0 flex-1 items-center gap-1.5">
            {headerStart}
            <h2
              id={titleId}
              class="truncate text-base font-semibold text-zinc-900 dark:text-zinc-50"
            >
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <CloseIcon />
          </button>
        </div>

        {subHeader ? (
          <div class="shrink-0 border-b border-zinc-200/80 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
            {subHeader}
          </div>
        ) : null}

        <div ref={bodyRef} class="flex-1 overflow-y-auto px-4 py-4">
          {children}
        </div>

        {footer ? (
          <div class="shrink-0 border-t border-zinc-200/80 bg-white px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] dark:border-zinc-800 dark:bg-zinc-900">
            {footer}
          </div>
        ) : (
          <div class="pb-safe shrink-0" />
        )}
      </div>
    </div>
  );
}
