import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type {
  GroupState,
  MoneyParseErrorCode,
  ProjectedSettlementEntry,
  SettlementEntry,
} from '../domain';
import { useI18n } from '../i18n';
import {
  formatEntryDate,
  formatGroupMoney,
  formatParticipantLabel,
} from '../screens/groupViewModel';
import { BottomSheet } from './BottomSheet';
import { AlertCircleIcon, AlertTriangleIcon, ArrowForwardIcon, TrashIcon } from './Icons';
import {
  buildSettlementParticipantOptions,
  createSettlementFormDraft,
  EMPTY_SETTLEMENT_ERRORS,
  MAX_SETTLEMENT_NOTE_LENGTH,
  SETTLEMENT_NOTE_COUNTER_THRESHOLD,
  validateSettlementDraft,
  type SettlementFormDraft,
  type SettlementFormErrors,
  type SettlementPrefill,
} from './settlementValidation';

export interface SettlementSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly state: GroupState;
  readonly selfParticipantId?: string;
  readonly isExpired: boolean;
  /** Existing settlement to edit/view, or null when creating a new settlement. */
  readonly entry: ProjectedSettlementEntry | null;
  /** Optional prefill from a suggested transfer in the Balances tab. */
  readonly prefill: SettlementPrefill | null;
  readonly onSave: (entry: SettlementEntry) => Promise<void>;
  readonly onDelete: (entry: ProjectedSettlementEntry) => Promise<void>;
}

function focusAndScroll(element: HTMLElement | null): void {
  if (!element) {
    return;
  }
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  element.focus();
}

export function SettlementSheet({
  open,
  onClose,
  state,
  selfParticipantId,
  isExpired,
  entry,
  prefill,
  onSave,
  onDelete,
}: SettlementSheetProps) {
  const { locale, t } = useI18n();
  const decimalSeparator: '.' | ',' = locale === 'de' ? ',' : '.';

  const formId = useId();
  const amountInputId = useId();
  const amountErrorId = useId();
  const fromSelectId = useId();
  const fromErrorId = useId();
  const toSelectId = useId();
  const toErrorId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const noteInputId = useId();
  const noteErrorId = useId();

  const amountInputRef = useRef<HTMLInputElement>(null);
  const fromSelectRef = useRef<HTMLSelectElement>(null);
  const toSelectRef = useRef<HTMLSelectElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);

  // Guard form initialization so background syncs never overwrite in-progress edits.
  const initializedSessionRef = useRef<string | null>(null);

  const isReadOnly = isExpired;

  const [draft, setDraft] = useState<SettlementFormDraft>(() =>
    createSettlementFormDraft(state, selfParticipantId, entry, prefill, decimalSeparator),
  );
  const [errors, setErrors] = useState<SettlementFormErrors>(EMPTY_SETTLEMENT_ERRORS);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = entry
      ? `edit:${entry.entryId}`
      : prefill
        ? `prefill:${prefill.fromParticipantId}:${prefill.toParticipantId}:${prefill.amount}`
        : 'create';

    if (initializedSessionRef.current === sessionKey) {
      return;
    }

    initializedSessionRef.current = sessionKey;
    setDraft(createSettlementFormDraft(state, selfParticipantId, entry, prefill, decimalSeparator));
    setErrors(EMPTY_SETTLEMENT_ERRORS);
    setSubmitError(null);
    setSubmitting(false);
    setDeleting(false);
  }, [open, entry, prefill, state, selfParticipantId, decimalSeparator]);

  const participantOptions = useMemo(
    () => buildSettlementParticipantOptions(state, entry, prefill),
    [state, entry, prefill],
  );
  const participantIds = useMemo(
    () => participantOptions.map((option) => option.participantId),
    [participantOptions],
  );

  const removedLabel = t('common.removedParticipant');
  const unknownLabel = t('group.unknownParticipant');

  const formatName = (participantId: string) =>
    formatParticipantLabel(participantId, state.participantsById, removedLabel, unknownLabel);

  const formatMoneyAmount = (amount: number) =>
    formatGroupMoney(amount, state.currencyCode, state.minorUnitDigits, locale);

  const formatMoneyError = (code: MoneyParseErrorCode): string => {
    switch (code) {
      case 'empty':
        return t('expense.errorAmountEmpty');
      case 'negative':
        return t('expense.errorAmountNegative');
      case 'zero_not_allowed':
        return t('expense.errorAmountZero');
      case 'multiple_separators':
        return t('expense.errorAmountMultipleSeparators');
      case 'decimals_not_allowed':
        return t('expense.errorAmountDecimalsNotAllowed');
      case 'too_many_decimals':
        return t('expense.errorAmountTooManyDecimals', { digits: state.minorUnitDigits });
      case 'exceeds_max':
        return t('expense.errorAmountExceedsMax');
      case 'invalid_format':
        return t('expense.errorAmountInvalidFormat');
    }
  };

  const handleAmountInput = (value: string) => {
    setDraft((prev) => ({ ...prev, amountInput: value }));
    setSubmitError(null);
    if (errors.amount !== undefined) {
      setErrors((prev) => ({ ...prev, amount: undefined }));
    }
  };

  const handleFromChange = (value: string) => {
    setDraft((prev) => ({ ...prev, fromParticipantId: value }));
    setSubmitError(null);
    setErrors((prev) => {
      if (prev.fromParticipantId === undefined && prev.toParticipantId !== 'same_participant') {
        return prev;
      }
      return {
        ...prev,
        fromParticipantId: undefined,
        toParticipantId:
          prev.toParticipantId === 'same_participant' ? undefined : prev.toParticipantId,
      };
    });
  };

  const handleToChange = (value: string) => {
    setDraft((prev) => ({ ...prev, toParticipantId: value }));
    setSubmitError(null);
    if (errors.toParticipantId !== undefined) {
      setErrors((prev) => ({ ...prev, toParticipantId: undefined }));
    }
  };

  const handleSwapParticipants = () => {
    setDraft((prev) => ({
      ...prev,
      fromParticipantId: prev.toParticipantId,
      toParticipantId: prev.fromParticipantId,
    }));
    setSubmitError(null);
    setErrors((prev) => ({
      ...prev,
      fromParticipantId: undefined,
      toParticipantId: undefined,
    }));
  };

  const handleDateInput = (value: string) => {
    setDraft((prev) => ({ ...prev, date: value }));
    setSubmitError(null);
    if (errors.date !== undefined) {
      setErrors((prev) => ({ ...prev, date: undefined }));
    }
  };

  const handleNoteInput = (value: string) => {
    setDraft((prev) => ({ ...prev, note: value }));
    setSubmitError(null);
    if (errors.note !== undefined) {
      setErrors((prev) => ({ ...prev, note: undefined }));
    }
  };

  const focusFirstError = (nextErrors: SettlementFormErrors) => {
    if (nextErrors.amount !== undefined) {
      focusAndScroll(amountInputRef.current);
      return;
    }
    if (nextErrors.fromParticipantId !== undefined) {
      focusAndScroll(fromSelectRef.current);
      return;
    }
    if (nextErrors.toParticipantId !== undefined) {
      focusAndScroll(toSelectRef.current);
      return;
    }
    if (nextErrors.date !== undefined) {
      focusAndScroll(dateInputRef.current);
      return;
    }
    if (nextErrors.note !== undefined) {
      focusAndScroll(noteInputRef.current);
    }
  };

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    if (isReadOnly || submitting || deleting) {
      return;
    }

    const result = validateSettlementDraft(draft, {
      minorUnitDigits: state.minorUnitDigits,
      participantIds,
      existingEntryId: entry?.entryId,
    });

    if (!result.ok) {
      setErrors(result.errors);
      focusFirstError(result.errors);
      return;
    }

    setErrors(EMPTY_SETTLEMENT_ERRORS);
    setSubmitError(null);
    setSubmitting(true);

    try {
      await onSave(result.entry);
      onClose();
    } catch {
      setSubmitError(t('settlement.saveError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!entry || isReadOnly || submitting || deleting) {
      return;
    }

    setSubmitError(null);
    setDeleting(true);

    try {
      await onDelete(entry);
      onClose();
    } catch {
      setSubmitError(t('settlement.deleteError'));
    } finally {
      setDeleting(false);
    }
  };

  const sheetTitle = isReadOnly
    ? t('settlement.viewTitle')
    : entry
      ? t('settlement.editTitle')
      : t('settlement.createTitle');

  const amountErrorText = errors.amount ? formatMoneyError(errors.amount) : null;
  const fromErrorText =
    errors.fromParticipantId === 'required' ? t('settlement.errorFromRequired') : null;
  const toErrorText =
    errors.toParticipantId === 'required'
      ? t('settlement.errorToRequired')
      : errors.toParticipantId === 'same_participant'
        ? t('settlement.errorSameParticipant')
        : null;
  const dateErrorText = errors.date === 'invalid' ? t('settlement.errorDateInvalid') : null;
  const noteErrorText =
    errors.note === 'too_long'
      ? t('settlement.errorNoteTooLong', { max: MAX_SETTLEMENT_NOTE_LENGTH })
      : null;

  const amountInputMode = state.minorUnitDigits === 0 ? 'numeric' : 'decimal';
  const amountPlaceholder =
    state.minorUnitDigits === 0
      ? t('expense.amountPlaceholderZeroDigits')
      : t('expense.amountPlaceholder');

  const footer = isReadOnly ? (
    <button
      type="button"
      onClick={onClose}
      class="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-semibold text-zinc-900 transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
    >
      {t('common.close')}
    </button>
  ) : (
    <div class="flex items-center gap-3">
      {entry ? (
        <button
          type="button"
          onClick={() => void handleDelete()}
          disabled={submitting || deleting}
          aria-label={t('settlement.deleteAriaLabel')}
          class="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-rose-300/80 px-3.5 py-2.5 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 disabled:opacity-50 dark:border-rose-900/70 dark:text-rose-400 dark:hover:bg-rose-950/40"
        >
          <TrashIcon class="size-4" />
          <span>{deleting ? t('settlement.deletingButton') : t('common.delete')}</span>
        </button>
      ) : null}

      <button
        type="submit"
        form={formId}
        disabled={submitting || deleting}
        class="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
      >
        {submitting ? t('settlement.savingButton') : t('common.save')}
      </button>
    </div>
  );

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={sheetTitle}
      initialFocusRef={isReadOnly ? undefined : amountInputRef}
      footer={footer}
    >
      {isReadOnly && entry ? (
        <div class="space-y-5 text-start">
          <div
            role="status"
            class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
          >
            <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <p class="leading-relaxed">{t('settlement.readOnlyExpiredBanner')}</p>
          </div>

          <div class="rounded-2xl border border-zinc-200 bg-zinc-50/80 px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p class="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {formatEntryDate(entry.date, locale)}
            </p>
            <p class="mt-1 text-2xl font-bold tracking-tight text-zinc-900 tabular-nums dark:text-zinc-50">
              {formatMoneyAmount(entry.amount)}
            </p>
            <p class="mt-2 flex flex-wrap items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200">
              <span>{formatName(entry.fromParticipantId)}</span>
              <ArrowForwardIcon class="size-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
              <span>{formatName(entry.toParticipantId)}</span>
            </p>
            {entry.note ? (
              <p class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{entry.note}</p>
            ) : null}
          </div>
        </div>
      ) : (
        <form
          id={formId}
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
          class="space-y-5 text-start"
        >
          {submitError ? (
            <div
              role="alert"
              class="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200"
            >
              <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
              <span>{submitError}</span>
            </div>
          ) : null}

          {/* Amount */}
          <div>
            <label
              for={amountInputId}
              class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
            >
              {t('settlement.amountLabel')}
            </label>
            <div class="relative mt-1.5">
              <input
                ref={amountInputRef}
                id={amountInputId}
                type="text"
                inputMode={amountInputMode}
                autocomplete="off"
                placeholder={amountPlaceholder}
                value={draft.amountInput}
                onInput={(event) =>
                  handleAmountInput((event.currentTarget as HTMLInputElement).value)
                }
                aria-invalid={amountErrorText ? 'true' : undefined}
                aria-describedby={amountErrorText ? amountErrorId : undefined}
                class={`min-h-12 w-full rounded-xl border bg-white py-2.5 ps-3.5 pe-16 text-xl font-semibold text-zinc-900 tabular-nums transition-colors placeholder:text-zinc-400 focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-600 ${
                  amountErrorText
                    ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                    : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                }`}
              />
              <span
                aria-hidden="true"
                class="pointer-events-none absolute inset-y-0 end-3.5 flex items-center text-sm font-semibold text-zinc-500 dark:text-zinc-400"
              >
                {state.currencyCode}
              </span>
            </div>
            {amountErrorText ? (
              <p
                id={amountErrorId}
                role="alert"
                class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
              >
                <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                <span>{amountErrorText}</span>
              </p>
            ) : null}
          </div>

          {/* From -> To with swap */}
          <div class="space-y-3">
            <div class="flex items-end gap-2">
              <div class="min-w-0 flex-1">
                <label
                  for={fromSelectId}
                  class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
                >
                  {t('settlement.fromLabel')}
                </label>
                <select
                  ref={fromSelectRef}
                  id={fromSelectId}
                  value={draft.fromParticipantId}
                  onChange={(event) =>
                    handleFromChange((event.currentTarget as HTMLSelectElement).value)
                  }
                  aria-invalid={fromErrorText ? 'true' : undefined}
                  aria-describedby={fromErrorText ? fromErrorId : undefined}
                  class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-zinc-900 transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 ${
                    fromErrorText
                      ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                      : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                  }`}
                >
                  {participantOptions.map((option) => (
                    <option key={option.participantId} value={option.participantId}>
                      {formatName(option.participantId)}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSwapParticipants}
                aria-label={t('settlement.swapAriaLabel')}
                class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-zinc-300 bg-zinc-50 text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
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
                  <path d="M7 16V4m0 0L3 8m4-4 4 4" />
                  <path d="M17 8v12m0 0 4-4m-4 4-4-4" />
                </svg>
              </button>
            </div>
            {fromErrorText ? (
              <p
                id={fromErrorId}
                role="alert"
                class="flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
              >
                <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                <span>{fromErrorText}</span>
              </p>
            ) : null}

            <div>
              <label
                for={toSelectId}
                class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
              >
                {t('settlement.toLabel')}
              </label>
              <select
                ref={toSelectRef}
                id={toSelectId}
                value={draft.toParticipantId}
                onChange={(event) =>
                  handleToChange((event.currentTarget as HTMLSelectElement).value)
                }
                aria-invalid={toErrorText ? 'true' : undefined}
                aria-describedby={toErrorText ? toErrorId : undefined}
                class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-zinc-900 transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 ${
                  toErrorText
                    ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                    : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                }`}
              >
                {participantOptions.map((option) => (
                  <option key={option.participantId} value={option.participantId}>
                    {formatName(option.participantId)}
                  </option>
                ))}
              </select>
              {toErrorText ? (
                <p
                  id={toErrorId}
                  role="alert"
                  class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
                >
                  <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                  <span>{toErrorText}</span>
                </p>
              ) : null}
            </div>
          </div>

          {/* Date */}
          <div>
            <label
              for={dateInputId}
              class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
            >
              {t('settlement.dateLabel')}
            </label>
            <input
              ref={dateInputRef}
              id={dateInputId}
              type="date"
              value={draft.date}
              onInput={(event) => handleDateInput((event.currentTarget as HTMLInputElement).value)}
              aria-invalid={dateErrorText ? 'true' : undefined}
              aria-describedby={dateErrorText ? dateErrorId : undefined}
              class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-zinc-900 transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 ${
                dateErrorText
                  ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                  : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
              }`}
            />
            {dateErrorText ? (
              <p
                id={dateErrorId}
                role="alert"
                class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
              >
                <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                <span>{dateErrorText}</span>
              </p>
            ) : null}
          </div>

          {/* Optional Note */}
          <div>
            <div class="flex items-center justify-between gap-2">
              <label
                for={noteInputId}
                class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
              >
                {t('settlement.noteLabel')}
              </label>
              {draft.note.length >= SETTLEMENT_NOTE_COUNTER_THRESHOLD ? (
                <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                  {t('settlement.noteCounter', {
                    count: draft.note.length,
                    max: MAX_SETTLEMENT_NOTE_LENGTH,
                  })}
                </span>
              ) : null}
            </div>
            <input
              ref={noteInputRef}
              id={noteInputId}
              type="text"
              maxLength={MAX_SETTLEMENT_NOTE_LENGTH}
              placeholder={t('settlement.notePlaceholder')}
              value={draft.note}
              onInput={(event) => handleNoteInput((event.currentTarget as HTMLInputElement).value)}
              aria-invalid={noteErrorText ? 'true' : undefined}
              aria-describedby={noteErrorText ? noteErrorId : undefined}
              class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-zinc-900 transition-colors placeholder:text-zinc-400 focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500 ${
                noteErrorText
                  ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                  : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
              }`}
            />
            {noteErrorText ? (
              <p
                id={noteErrorId}
                role="alert"
                class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
              >
                <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                <span>{noteErrorText}</span>
              </p>
            ) : null}
          </div>
        </form>
      )}
    </BottomSheet>
  );
}
