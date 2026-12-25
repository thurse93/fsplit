import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { useI18n } from '../i18n';
import type { StoredGroupStatus } from '../storage';
import { AlertTriangleIcon } from './Icons';

export interface ConfirmRemoveGroupDialogProps {
  readonly open: boolean;
  readonly groupName: string;
  readonly groupStatus: StoredGroupStatus;
  readonly onCancel: () => void;
  readonly onConfirm: () => Promise<void>;
}

/**
 * Confirmation alertdialog before deleting a group from local IndexedDB storage,
 * with severity-matched copy for local_pending vs. active vs. expired groups.
 */
export function ConfirmRemoveGroupDialog({
  open,
  groupName,
  groupStatus,
  onCancel,
  onConfirm,
}: ConfirmRemoveGroupDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const bodyId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRemoving(false);
    cancelButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancelRef.current();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const bodyText =
    groupStatus === 'local_pending'
      ? t('removeGroup.bodyLocalPending', { name: groupName })
      : groupStatus === 'expired'
        ? t('removeGroup.bodyExpired', { name: groupName })
        : t('removeGroup.bodyActive', { name: groupName });

  const handleConfirm = async () => {
    if (removing) return;
    setRemoving(true);
    try {
      await onConfirm();
    } catch {
      setRemoving(false);
    }
  };

  return (
    <div
      class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[1px]"
      onClick={(event) => {
        if (event.target === event.currentTarget && !removing) {
          onCancel();
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        class="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-5 text-start shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div class="flex items-start gap-3">
          <div class="flex size-10 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400">
            <AlertTriangleIcon />
          </div>
          <div class="min-w-0 flex-1">
            <h2 id={titleId} class="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              {t('removeGroup.title')}
            </h2>
            <p id={bodyId} class="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              {bodyText}
            </p>
          </div>
        </div>

        <div class="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={removing}
            onClick={onCancel}
            class="min-h-11 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={() => void handleConfirm()}
            class="min-h-11 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 disabled:opacity-60 dark:bg-red-500 dark:text-zinc-950 dark:hover:bg-red-400"
          >
            {removing ? t('removeGroup.removingButton') : t('removeGroup.confirmButton')}
          </button>
        </div>
      </div>
    </div>
  );
}
