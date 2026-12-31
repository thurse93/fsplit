import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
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

interface ActiveDrag {
  readonly pointerId: number;
  readonly startY: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
}

type DragSettlement = 'close' | 'external-close' | 'reset' | null;
type SheetMotionPhase = 'closed' | 'opening' | 'open' | 'closing';

const DRAG_CLOSE_DISTANCE = 120;
const DRAG_FLICK_MIN_DISTANCE = 40;
const DRAG_FLICK_VELOCITY = 0.65;
const SHEET_TRANSITION_DURATION = 150;
const SHEET_TRANSITION_EASING = 'ease-out';

/**
 * Accessible mobile-first modal bottom sheet with dvh sizing, drag-to-dismiss,
 * Escape handling, keyboard focus trap, and focus restoration on close.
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
  const backdropRef = useRef<HTMLDivElement>(null);
  const [motionPhase, setMotionPhaseState] = useState<SheetMotionPhase>(
    open ? 'opening' : 'closed',
  );
  const motionPhaseRef = useRef(motionPhase);
  motionPhaseRef.current = motionPhase;
  const [isPresent, setIsPresentState] = useState(open);
  const isPresentRef = useRef(isPresent);
  isPresentRef.current = isPresent;
  const setMotionPhase = (phase: SheetMotionPhase) => {
    motionPhaseRef.current = phase;
    setMotionPhaseState(phase);
  };
  const setIsPresent = (present: boolean) => {
    isPresentRef.current = present;
    setIsPresentState(present);
  };
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const dragRef = useRef<ActiveDrag | null>(null);
  const dragSettlementRef = useRef<DragSettlement>(null);

  const clearDragStyles = () => {
    dialogRef.current?.style.removeProperty('translate');
    dialogRef.current?.style.removeProperty('transition');
    backdropRef.current?.style.removeProperty('background-color');
    backdropRef.current?.style.removeProperty('backdrop-filter');
    backdropRef.current?.style.removeProperty('transition');
    dragSettlementRef.current = null;
  };

  const finishCloseImmediately = (notifyParent: boolean) => {
    clearDragStyles();
    setMotionPhase('closed');
    setIsPresent(false);
    if (notifyParent) {
      onCloseRef.current();
    }
  };

  const startExitAnimation = (settlement: 'close' | 'external-close') => {
    const dialogEl = dialogRef.current;
    const backdropEl = backdropRef.current;
    if (!dialogEl || !backdropEl) {
      finishCloseImmediately(settlement === 'close');
      return;
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishCloseImmediately(settlement === 'close');
      return;
    }

    dragRef.current = null;
    dragSettlementRef.current = settlement;
    dialogEl.style.transition = `translate ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}`;
    backdropEl.style.transition = `background-color ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}, backdrop-filter ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}`;
    setMotionPhase('closing');
    backdropEl.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    backdropEl.style.backdropFilter = 'blur(0px)';
  };

  const requestClose = () => {
    if (motionPhaseRef.current === 'closing') {
      return;
    }

    if (motionPhaseRef.current !== 'open') {
      finishCloseImmediately(true);
      return;
    }

    startExitAnimation('close');
  };

  const settleDrag = (shouldClose: boolean) => {
    const dialogEl = dialogRef.current;
    const backdropEl = backdropRef.current;
    if (!dialogEl || !backdropEl) {
      return;
    }

    if (shouldClose) {
      requestClose();
      return;
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      clearDragStyles();
      return;
    }

    dragSettlementRef.current = 'reset';
    dialogEl.style.transition = `translate ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}`;
    backdropEl.style.transition = `background-color ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}, backdrop-filter ${SHEET_TRANSITION_DURATION}ms ${SHEET_TRANSITION_EASING}`;
    requestAnimationFrame(() => {
      if (!dialogEl.isConnected || !backdropEl.isConnected) {
        return;
      }

      dialogEl.style.removeProperty('translate');
      backdropEl.style.removeProperty('background-color');
      backdropEl.style.removeProperty('backdrop-filter');
    });
  };

  const updateDrag = (clientY: number) => {
    const drag = dragRef.current;
    if (!drag) {
      return 0;
    }

    const now = performance.now();
    const movement = clientY - drag.lastY;
    const elapsed = Math.max(now - drag.lastTime, 1);
    if (movement !== 0) {
      drag.velocityY = movement / elapsed;
    } else if (now - drag.lastTime > 100) {
      drag.velocityY = 0;
    }
    drag.lastY = clientY;
    drag.lastTime = now;

    const distance = Math.max(clientY - drag.startY, 0);
    if (distance > 0 || drag.moved) {
      const dialogEl = dialogRef.current;
      const backdropEl = backdropRef.current;
      if (dialogEl && backdropEl) {
        if (!drag.moved && distance > 0) {
          dialogEl.style.transition = 'none';
          backdropEl.style.transition = 'none';
          drag.moved = true;
        }

        const progress = Math.min(distance / DRAG_CLOSE_DISTANCE, 1);
        dialogEl.style.translate = `0 ${distance}px`;
        backdropEl.style.backgroundColor = `rgba(0, 0, 0, ${0.6 * (1 - progress)})`;
        backdropEl.style.backdropFilter = `blur(${1 * (1 - progress)}px)`;
      }
    }

    return distance;
  };

  useEffect(() => {
    if (open) {
      setIsPresent(true);
      setMotionPhase('opening');
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setMotionPhase('open');
        return;
      }

      const animationFrame = requestAnimationFrame(() => {
        if (motionPhaseRef.current === 'opening') {
          setMotionPhase('open');
        }
      });
      return () => cancelAnimationFrame(animationFrame);
    }

    if (!isPresentRef.current || motionPhaseRef.current === 'closing') {
      return;
    }

    if (motionPhaseRef.current === 'opening') {
      finishCloseImmediately(false);
      return;
    }

    startExitAnimation('external-close');
  }, [open]);

  useEffect(() => {
    if (!isPresent) return;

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
        if (onEscapeRef.current) {
          onEscapeRef.current();
        } else {
          requestClose();
        }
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
  }, [isPresent, initialFocusRef]);

  if (!open && !isPresent) {
    return null;
  }

  return (
    <div
      ref={backdropRef}
      aria-hidden={suspended ? 'true' : undefined}
      data-testid="bottom-sheet-backdrop"
      class={`fixed inset-0 z-50 flex items-end justify-center transition-[background-color,backdrop-filter] duration-150 ease-out motion-reduce:transition-none ${
        motionPhase === 'open'
          ? 'bg-black/60 backdrop-blur-[1px]'
          : 'bg-transparent backdrop-blur-0'
      }`}
      onClick={(event) => {
        if (!suspended && event.target === event.currentTarget) {
          requestClose();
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
        } transition-[translate] duration-150 ease-out motion-reduce:transition-none`}
        style={{ translate: motionPhase === 'open' ? '0 0' : '0 100%' }}
        onTransitionEnd={(event) => {
          if (
            event.target !== event.currentTarget ||
            (event.propertyName !== 'translate' && event.propertyName !== 'transform')
          ) {
            return;
          }

          if (
            dragSettlementRef.current === 'close' ||
            dragSettlementRef.current === 'external-close'
          ) {
            const shouldNotifyParent = dragSettlementRef.current === 'close';
            clearDragStyles();
            setMotionPhase('closed');
            setIsPresent(false);
            if (shouldNotifyParent) {
              onCloseRef.current();
            }
          } else if (dragSettlementRef.current === 'reset') {
            clearDragStyles();
          }
        }}
      >
        <div
          aria-hidden="true"
          class="relative flex shrink-0 select-none items-center justify-center py-2"
          data-testid="bottom-sheet-drag-handle"
          onPointerDown={(event) => {
            if (
              suspendedRef.current ||
              motionPhaseRef.current !== 'open' ||
              dragRef.current ||
              dragSettlementRef.current ||
              !event.isPrimary ||
              (event.pointerType === 'mouse' && event.button !== 0)
            ) {
              return;
            }

            dragRef.current = {
              pointerId: event.pointerId,
              startY: event.clientY,
              lastY: event.clientY,
              lastTime: performance.now(),
              velocityY: 0,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (dragRef.current?.pointerId === event.pointerId) {
              updateDrag(event.clientY);
            }
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) {
              return;
            }

            const distance = updateDrag(event.clientY);
            dragRef.current = null;

            if (distance === 0) {
              if (drag.moved) {
                clearDragStyles();
              }
              return;
            }

            const shouldClose =
              distance >= DRAG_CLOSE_DISTANCE ||
              (distance >= DRAG_FLICK_MIN_DISTANCE && drag.velocityY >= DRAG_FLICK_VELOCITY);
            settleDrag(shouldClose);
          }}
          onPointerCancel={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) {
              return;
            }

            updateDrag(event.clientY);
            dragRef.current = null;
            if (drag.moved) {
              settleDrag(false);
            }
          }}
        >
          <span
            aria-hidden="true"
            class="absolute left-1/2 top-1/2 z-10 h-11 w-14 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab active:cursor-grabbing"
            data-testid="bottom-sheet-drag-hit-area"
          />
          <span
            class="pointer-events-none h-1 w-10 rounded-full bg-zinc-300 dark:bg-zinc-600"
            data-testid="bottom-sheet-drag-pill"
          />
        </div>

        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 px-4 py-1 dark:border-zinc-800">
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
            onClick={requestClose}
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
