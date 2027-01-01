import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { MAX_ACTIVE_PARTICIPANTS, MAX_PARTICIPANT_NAME_LENGTH, type Participant } from '../domain';
import { useI18n } from '../i18n';
import {
  validateAddParticipant,
  type AddParticipantValidationError,
} from './groupSettingsValidation';
import { AlertCircleIcon, ArrowBackIcon, ChevronForwardIcon, PlusIcon } from './Icons';

export interface IdentityModalProps {
  readonly open: boolean;
  readonly groupName: string;
  readonly participants: readonly Participant[];
  readonly readOnly?: boolean;
  readonly historyGeneration: number;
  readonly staleEdit: boolean;
  readonly onSelectParticipant: (participantId: string, generation: number) => Promise<void>;
  readonly onCreateAndSelectSelf: (name: string, generation: number) => Promise<void>;
  readonly onBackToOverview: () => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const NAME_COUNTER_THRESHOLD = Math.floor(MAX_PARTICIPANT_NAME_LENGTH * 0.8);

/**
 * Mandatory blocking dialog ("Who are you?") shown when an active/local_pending group
 * has no valid local selfParticipantId. Cannot be dismissed via backdrop or Escape;
 * always offers "Back to overview".
 */
export function IdentityModal({
  open,
  groupName,
  participants,
  readOnly = false,
  historyGeneration,
  staleEdit,
  onSelectParticipant,
  onCreateAndSelectSelf,
  onBackToOverview,
}: IdentityModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const subtitleId = useId();
  const newNameInputId = useId();
  const newNameErrorId = useId();

  const dialogRef = useRef<HTMLDivElement>(null);
  const newNameInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const sessionGenerationRef = useRef(historyGeneration);

  const [newName, setNewName] = useState('');
  const [nameError, setNameError] = useState<AddParticipantValidationError | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const atLimit = participants.length >= MAX_ACTIVE_PARTICIPANTS;

  useLayoutEffect(() => {
    if (open) sessionGenerationRef.current = historyGeneration;
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset form state only when the modal transitions from closed to open.
  useEffect(() => {
    if (!open) return;
    setNewName('');
    setNameError(null);
    setActionError(null);
    setSubmitting(false);
  }, [open]);

  // Body scroll lock, focus management, and keyboard focus trap (no Escape dismiss).
  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const dialogEl = dialogRef.current;
    if (dialogEl) {
      const focusables = dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const first = focusables[0];
      if (first) {
        first.focus();
      } else {
        dialogEl.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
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
        return;
      }

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const handleSelectExisting = async (participantId: string) => {
    if (submitting) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await onSelectParticipant(participantId, sessionGenerationRef.current);
    } catch {
      if (mountedRef.current) {
        setActionError(t('identity.saveError'));
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleNewNameInput = (value: string) => {
    setNewName(value);
    if (nameError && validateAddParticipant(value, participants.length) === null) {
      setNameError(null);
    }
    if (actionError) {
      setActionError(null);
    }
  };

  const handleCreateSelf = async (event: Event) => {
    event.preventDefault();
    if (submitting || readOnly) return;

    const validationError = validateAddParticipant(newName, participants.length);
    if (validationError) {
      setNameError(validationError);
      newNameInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      await onCreateAndSelectSelf(newName.trim(), sessionGenerationRef.current);
    } catch {
      if (mountedRef.current) {
        setActionError(t('identity.saveError'));
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const nameErrorText =
    nameError === 'required'
      ? t('identity.nameErrorRequired')
      : nameError === 'too_long'
        ? t('identity.nameErrorTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : nameError === 'max_reached'
          ? t('identity.limitReached', { max: MAX_ACTIVE_PARTICIPANTS })
          : null;

  return (
    <div class="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-[2px] sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitleId}
        tabIndex={-1}
        class="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-2xl border-t border-zinc-200 bg-white shadow-2xl outline-none sm:rounded-2xl sm:border dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div class="shrink-0 border-b border-zinc-200/80 px-5 pt-5 pb-4 text-start dark:border-zinc-800">
          <p class="truncate text-xs font-medium text-emerald-700 dark:text-emerald-400">
            {groupName}
          </p>
          <h2 id={titleId} class="mt-0.5 text-lg font-semibold text-zinc-900 dark:text-zinc-50">
            {t('identity.title')}
          </h2>
          <p
            id={subtitleId}
            class="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400"
          >
            {t('identity.subtitle')}
          </p>
        </div>

        <div class="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {staleEdit ? (
            <p
              role="alert"
              class="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-start text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/35 dark:text-amber-200"
            >
              {t('group.staleEditNotice')}
            </p>
          ) : null}
          {actionError ? (
            <div
              role="alert"
              class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-start text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          ) : null}

          {participants.length > 0 ? (
            <div role="list" aria-label={t('identity.participantsAriaLabel')} class="space-y-2">
              {participants.map((participant) => (
                <button
                  key={participant.participantId}
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSelectExisting(participant.participantId)}
                  class="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-start text-sm font-medium text-zinc-900 transition-colors hover:border-emerald-500/60 hover:bg-emerald-50/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-100 dark:hover:border-emerald-500/50 dark:hover:bg-emerald-950/40"
                >
                  <span class="min-w-0 flex-1 truncate">{participant.name}</span>
                  <ChevronForwardIcon class="size-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
                </button>
              ))}
            </div>
          ) : null}

          <div class="border-t border-zinc-200/80 pt-4 text-start dark:border-zinc-800">
            <h3 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
              {t('identity.notListedHeading')}
            </h3>

            {readOnly ? (
              <p class="mt-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/50 dark:text-zinc-400">
                {t('identity.readOnlyCreateDisabled')}
              </p>
            ) : atLimit ? (
              <p class="mt-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/50 dark:text-zinc-400">
                {t('identity.limitReached', { max: MAX_ACTIVE_PARTICIPANTS })}
              </p>
            ) : (
              <form onSubmit={handleCreateSelf} noValidate class="mt-2.5 space-y-2">
                <div class="flex items-baseline justify-between gap-2">
                  <label
                    htmlFor={newNameInputId}
                    class="text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    {t('identity.newNameLabel')}
                  </label>
                  {newName.length >= NAME_COUNTER_THRESHOLD ? (
                    <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                      {newName.length} / {MAX_PARTICIPANT_NAME_LENGTH}
                    </span>
                  ) : null}
                </div>

                <div class="flex items-center gap-2">
                  <input
                    ref={newNameInputRef}
                    id={newNameInputId}
                    type="text"
                    value={newName}
                    maxLength={MAX_PARTICIPANT_NAME_LENGTH}
                    disabled={submitting}
                    placeholder={t('identity.newNamePlaceholder')}
                    aria-invalid={nameErrorText ? 'true' : undefined}
                    aria-describedby={nameErrorText ? newNameErrorId : undefined}
                    onInput={(event) => handleNewNameInput(event.currentTarget.value)}
                    class={`min-h-11 min-w-0 flex-1 rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                      nameErrorText
                        ? 'border-red-500 dark:border-red-500/80'
                        : 'border-zinc-300 dark:border-zinc-700'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={submitting}
                    class="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                  >
                    <PlusIcon class="size-4" />
                    <span>
                      {submitting ? t('identity.addingSelfButton') : t('identity.addSelfButton')}
                    </span>
                  </button>
                </div>

                {nameErrorText ? (
                  <p
                    id={newNameErrorId}
                    role="alert"
                    class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
                  >
                    <AlertCircleIcon class="size-3.5 shrink-0" />
                    <span>{nameErrorText}</span>
                  </p>
                ) : null}
              </form>
            )}
          </div>
        </div>

        <div class="shrink-0 border-t border-zinc-200/80 px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] dark:border-zinc-800">
          <button
            type="button"
            onClick={onBackToOverview}
            class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <ArrowBackIcon class="size-4" />
            <span>{t('common.backToOverview')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
