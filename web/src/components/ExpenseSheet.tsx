import { useLayoutEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import {
  calculateExpenseSplit,
  type ExpenseEntry,
  type GroupState,
  type MoneyParseErrorCode,
  type ProjectedExpenseEntry,
} from '../domain';
import { useI18n } from '../i18n';
import {
  formatEntryDate,
  formatGroupMoney,
  formatParticipantLabel,
} from '../screens/groupViewModel';
import { BottomSheet } from './BottomSheet';
import { AlertCircleIcon, AlertTriangleIcon, TrashIcon } from './Icons';
import {
  buildExpenseParticipantOptions,
  computeSplitPreview,
  createExpenseFormDraft,
  EMPTY_EXPENSE_ERRORS,
  EXPENSE_DESCRIPTION_COUNTER_THRESHOLD,
  MAX_EXPENSE_DESCRIPTION_LENGTH,
  MAX_SHARE_VALUE,
  parseShareInput,
  validateExpenseDraft,
  type ExpenseFormDraft,
  type ExpenseFormErrors,
  type ExpenseSplitMode,
} from './expenseValidation';
import { ExpenseSplitEditor } from './ExpenseSplitEditor';
import { focusAndScroll } from './formFocus';

export interface ExpenseSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly state: GroupState;
  readonly selfParticipantId?: string;
  readonly isExpired: boolean;
  /** Existing expense to edit/view, or null when creating a new expense. */
  readonly entry: ProjectedExpenseEntry | null;
  readonly onSave: (entry: ExpenseEntry) => Promise<void>;
  readonly onDelete: (entry: ProjectedExpenseEntry) => Promise<void>;
}

export function ExpenseSheet({
  open,
  onClose,
  state,
  selfParticipantId,
  isExpired,
  entry,
  onSave,
  onDelete,
}: ExpenseSheetProps) {
  const { locale, t } = useI18n();
  const decimalSeparator: '.' | ',' = locale === 'de' ? ',' : '.';

  const formId = useId();
  const amountInputId = useId();
  const amountErrorId = useId();
  const descriptionInputId = useId();
  const descriptionErrorId = useId();
  const payerSelectId = useId();
  const payerErrorId = useId();
  const dateInputId = useId();
  const dateErrorId = useId();
  const splitErrorId = useId();

  const amountInputRef = useRef<HTMLInputElement>(null);
  const descriptionInputRef = useRef<HTMLInputElement>(null);
  const payerSelectRef = useRef<HTMLSelectElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const splitSectionRef = useRef<HTMLDivElement>(null);
  const exactInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const sharesInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Guard form initialization so background syncs never overwrite in-progress edits.
  const initializedSessionRef = useRef<string | null>(null);

  const isMultiPayer = entry !== null && entry.payers.length > 1;
  const isReadOnly = isExpired || isMultiPayer;

  const [draft, setDraft] = useState<ExpenseFormDraft>(() =>
    createExpenseFormDraft(state, selfParticipantId, entry, decimalSeparator),
  );
  const [errors, setErrors] = useState<ExpenseFormErrors>(EMPTY_EXPENSE_ERRORS);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useLayoutEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = entry ? `edit:${entry.entryId}` : 'create';
    if (initializedSessionRef.current === sessionKey) {
      return;
    }

    initializedSessionRef.current = sessionKey;
    setDraft(createExpenseFormDraft(state, selfParticipantId, entry, decimalSeparator));
    setErrors(EMPTY_EXPENSE_ERRORS);
    setSubmitError(null);
    setSubmitting(false);
    setDeleting(false);
  }, [open, entry, state, selfParticipantId, decimalSeparator]);

  const participantOptions = useMemo(
    () => buildExpenseParticipantOptions(state, entry),
    [state, entry],
  );
  const participantIds = useMemo(
    () => participantOptions.map((option) => option.participantId),
    [participantOptions],
  );

  const splitPreview = useMemo(
    () => computeSplitPreview(draft, participantIds, state.minorUnitDigits),
    [draft, participantIds, state.minorUnitDigits],
  );

  const readOnlyAllocations = useMemo(() => {
    if (!entry || !isReadOnly) {
      return [];
    }
    try {
      return calculateExpenseSplit(entry.amount, entry.split);
    } catch {
      return [];
    }
  }, [entry, isReadOnly]);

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

  const formatSplitError = (): string | null => {
    const splitError = errors.split;
    if (!splitError) {
      return null;
    }

    switch (splitError.code) {
      case 'equal_min_participants':
        return t('expense.errorEqualMinParticipants');
      case 'exact_row_invalid':
        return t('expense.errorExactRowInvalid');
      case 'exact_no_positive':
        return t('expense.errorExactNoPositive');
      case 'exact_mismatch_remaining':
        return t('expense.errorExactMismatchRemaining', {
          amount: formatMoneyAmount(splitError.difference),
        });
      case 'exact_mismatch_over':
        return t('expense.errorExactMismatchOver', {
          amount: formatMoneyAmount(splitError.difference),
        });
      case 'shares_invalid':
        return t('expense.errorSharesInvalid');
      case 'shares_no_positive':
        return t('expense.errorSharesNoPositive');
    }
  };

  const clearSplitErrors = () => {
    setErrors((prev) => {
      if (
        prev.split === undefined &&
        Object.keys(prev.exactRowErrors).length === 0 &&
        Object.keys(prev.sharesRowErrors).length === 0
      ) {
        return prev;
      }
      return {
        ...prev,
        split: undefined,
        exactRowErrors: {},
        sharesRowErrors: {},
      };
    });
  };

  const handleAmountInput = (value: string) => {
    setDraft((prev) => ({ ...prev, amountInput: value }));
    setSubmitError(null);
    setErrors((prev) => {
      if (prev.amount === undefined && prev.split === undefined) {
        return prev;
      }
      return {
        ...prev,
        amount: undefined,
        // Changing total amount may resolve an exact-sum mismatch immediately.
        split:
          prev.split?.code === 'exact_mismatch_remaining' ||
          prev.split?.code === 'exact_mismatch_over'
            ? undefined
            : prev.split,
      };
    });
  };

  const handleDescriptionInput = (value: string) => {
    setDraft((prev) => ({ ...prev, description: value }));
    setSubmitError(null);
    if (errors.description !== undefined) {
      setErrors((prev) => ({ ...prev, description: undefined }));
    }
  };

  const handlePayerChange = (value: string) => {
    setDraft((prev) => ({ ...prev, payerId: value }));
    setSubmitError(null);
    if (errors.payer !== undefined) {
      setErrors((prev) => ({ ...prev, payer: undefined }));
    }
  };

  const handleDateInput = (value: string) => {
    setDraft((prev) => ({ ...prev, date: value }));
    setSubmitError(null);
    if (errors.date !== undefined) {
      setErrors((prev) => ({ ...prev, date: undefined }));
    }
  };

  const handleSplitModeChange = (mode: ExpenseSplitMode) => {
    setDraft((prev) => ({ ...prev, splitMode: mode }));
    setSubmitError(null);
    clearSplitErrors();
  };

  const handleToggleEqualParticipant = (participantId: string) => {
    setDraft((prev) => {
      const exists = prev.equalSelectedIds.includes(participantId);
      const nextSelected = exists
        ? prev.equalSelectedIds.filter((id) => id !== participantId)
        : [...prev.equalSelectedIds, participantId];
      return { ...prev, equalSelectedIds: nextSelected };
    });
    setSubmitError(null);
    if (errors.split !== undefined) {
      setErrors((prev) => ({ ...prev, split: undefined }));
    }
  };

  const handleSelectAllEqual = () => {
    const activeIds = state.activeParticipants.map((participant) => participant.participantId);
    setDraft((prev) => ({ ...prev, equalSelectedIds: activeIds }));
    setSubmitError(null);
    if (errors.split !== undefined) {
      setErrors((prev) => ({ ...prev, split: undefined }));
    }
  };

  const handleExactInput = (participantId: string, value: string) => {
    setDraft((prev) => ({
      ...prev,
      exactInputs: { ...prev.exactInputs, [participantId]: value },
    }));
    setSubmitError(null);
    setErrors((prev) => {
      const hasRowError = prev.exactRowErrors[participantId] !== undefined;
      if (!hasRowError && prev.split === undefined) {
        return prev;
      }
      const nextRowErrors = { ...prev.exactRowErrors };
      delete nextRowErrors[participantId];
      return {
        ...prev,
        split: undefined,
        exactRowErrors: nextRowErrors,
      };
    });
  };

  const handleSharesInput = (participantId: string, value: string) => {
    setDraft((prev) => ({
      ...prev,
      sharesInputs: { ...prev.sharesInputs, [participantId]: value },
    }));
    setSubmitError(null);
    setErrors((prev) => {
      const hasRowError = prev.sharesRowErrors[participantId] !== undefined;
      if (!hasRowError && prev.split === undefined) {
        return prev;
      }
      const nextRowErrors = { ...prev.sharesRowErrors };
      delete nextRowErrors[participantId];
      return {
        ...prev,
        split: undefined,
        sharesRowErrors: nextRowErrors,
      };
    });
  };

  const handleStepShares = (participantId: string, delta: number) => {
    const raw = draft.sharesInputs[participantId] ?? '0';
    const parsed = parseShareInput(raw);
    const current = parsed.ok ? parsed.shares : 0;
    const next = Math.max(0, Math.min(MAX_SHARE_VALUE, current + delta));
    handleSharesInput(participantId, String(next));
  };

  const focusFirstError = (nextErrors: ExpenseFormErrors) => {
    if (nextErrors.amount !== undefined) {
      focusAndScroll(amountInputRef.current);
      return;
    }
    if (nextErrors.description !== undefined) {
      focusAndScroll(descriptionInputRef.current);
      return;
    }
    if (nextErrors.payer !== undefined) {
      focusAndScroll(payerSelectRef.current);
      return;
    }
    if (nextErrors.date !== undefined) {
      focusAndScroll(dateInputRef.current);
      return;
    }
    for (const id of participantIds) {
      if (nextErrors.exactRowErrors[id] !== undefined) {
        focusAndScroll(exactInputRefs.current[id] ?? null);
        return;
      }
    }
    for (const id of participantIds) {
      if (nextErrors.sharesRowErrors[id] !== undefined) {
        focusAndScroll(sharesInputRefs.current[id] ?? null);
        return;
      }
    }
    if (nextErrors.split !== undefined) {
      focusAndScroll(splitSectionRef.current);
    }
  };

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    if (isReadOnly || submitting || deleting) {
      return;
    }

    const result = validateExpenseDraft(draft, {
      minorUnitDigits: state.minorUnitDigits,
      participantIds,
      existingEntryId: entry?.entryId,
    });

    if (!result.ok) {
      setErrors(result.errors);
      focusFirstError(result.errors);
      return;
    }

    setErrors(EMPTY_EXPENSE_ERRORS);
    setSubmitError(null);
    setSubmitting(true);

    try {
      await onSave(result.entry);
      onClose();
    } catch {
      setSubmitError(t('expense.saveError'));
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
      setSubmitError(t('expense.deleteError'));
    } finally {
      setDeleting(false);
    }
  };

  const sheetTitle = isReadOnly
    ? t('expense.viewTitle')
    : entry
      ? t('expense.editTitle')
      : t('expense.createTitle');

  const amountErrorText = errors.amount ? formatMoneyError(errors.amount) : null;
  const descriptionErrorText =
    errors.description === 'required'
      ? t('expense.errorDescriptionRequired')
      : errors.description === 'too_long'
        ? t('expense.errorDescriptionTooLong', { max: MAX_EXPENSE_DESCRIPTION_LENGTH })
        : null;
  const splitErrorText = formatSplitError();

  const amountInputMode = state.minorUnitDigits === 0 ? 'numeric' : 'decimal';
  const amountPlaceholder =
    state.minorUnitDigits === 0
      ? t('expense.amountPlaceholderZeroDigits')
      : t('expense.amountPlaceholder');

  const splitModeLabel = (mode: ExpenseSplitMode): string => {
    switch (mode) {
      case 'equal':
        return t('expense.splitModeEqual');
      case 'exact':
        return t('expense.splitModeExact');
      case 'shares':
        return t('expense.splitModeShares');
    }
  };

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
          aria-label={t('expense.deleteAriaLabel')}
          class="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-rose-300/80 px-3.5 py-2.5 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 disabled:opacity-50 dark:border-rose-900/70 dark:text-rose-400 dark:hover:bg-rose-950/40"
        >
          <TrashIcon class="size-4" />
          <span>{deleting ? t('expense.deletingButton') : t('common.delete')}</span>
        </button>
      ) : null}

      <button
        type="submit"
        form={formId}
        disabled={submitting || deleting}
        class="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
      >
        {submitting ? t('expense.savingButton') : t('common.save')}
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
          {isMultiPayer ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p class="font-semibold">{t('expense.readOnlyMultiPayerTitle')}</p>
                <p class="mt-0.5 leading-relaxed">{t('expense.readOnlyMultiPayerBody')}</p>
              </div>
            </div>
          ) : (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <p class="leading-relaxed">{t('expense.readOnlyExpiredBanner')}</p>
            </div>
          )}

          <div class="rounded-2xl border border-zinc-200 bg-zinc-50/80 px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p class="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {formatEntryDate(entry.date, locale)}
            </p>
            <p class="mt-1 text-2xl font-bold tracking-tight text-zinc-900 tabular-nums dark:text-zinc-50">
              {formatMoneyAmount(entry.amount)}
            </p>
            <p class="mt-1 text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {entry.description}
            </p>
          </div>

          <section class="space-y-2">
            <h3 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
              {t('expense.paidByLabel')}
            </h3>
            <ul class="divide-y divide-zinc-200/80 rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
              {entry.payers.map((payer) => (
                <li
                  key={payer.participantId}
                  class="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                >
                  <span class="truncate font-medium text-zinc-900 dark:text-zinc-100">
                    {formatName(payer.participantId)}
                  </span>
                  <span class="shrink-0 font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
                    {formatMoneyAmount(payer.amount)}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                {t('expense.splitLabel')}
              </h3>
              <span class="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                {splitModeLabel(entry.split.mode)}
              </span>
            </div>
            <ul class="divide-y divide-zinc-200/80 rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
              {readOnlyAllocations.map((allocation) => {
                const shareWeight =
                  entry.split.mode === 'shares'
                    ? entry.split.participants.find(
                        (p) => p.participantId === allocation.participantId,
                      )?.shares
                    : undefined;
                return (
                  <li
                    key={allocation.participantId}
                    class="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                  >
                    <span class="min-w-0 truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {formatName(allocation.participantId)}
                      {shareWeight !== undefined ? (
                        <span class="ms-1.5 text-xs font-normal text-zinc-500 tabular-nums dark:text-zinc-400">
                          ({t('expense.sharesUnit', { count: shareWeight })})
                        </span>
                      ) : null}
                    </span>
                    <span class="shrink-0 font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
                      {formatMoneyAmount(allocation.amount)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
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
              {t('expense.amountLabel')}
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

          {/* Description */}
          <div>
            <div class="flex items-center justify-between gap-2">
              <label
                for={descriptionInputId}
                class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
              >
                {t('expense.descriptionLabel')}
              </label>
              {draft.description.length >= EXPENSE_DESCRIPTION_COUNTER_THRESHOLD ? (
                <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                  {t('expense.descriptionCounter', {
                    count: draft.description.length,
                    max: MAX_EXPENSE_DESCRIPTION_LENGTH,
                  })}
                </span>
              ) : null}
            </div>
            <input
              ref={descriptionInputRef}
              id={descriptionInputId}
              type="text"
              maxLength={MAX_EXPENSE_DESCRIPTION_LENGTH}
              placeholder={t('expense.descriptionPlaceholder')}
              value={draft.description}
              onInput={(event) =>
                handleDescriptionInput((event.currentTarget as HTMLInputElement).value)
              }
              aria-invalid={descriptionErrorText ? 'true' : undefined}
              aria-describedby={descriptionErrorText ? descriptionErrorId : undefined}
              class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-zinc-900 transition-colors placeholder:text-zinc-400 focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500 ${
                descriptionErrorText
                  ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                  : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
              }`}
            />
            {descriptionErrorText ? (
              <p
                id={descriptionErrorId}
                role="alert"
                class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
              >
                <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                <span>{descriptionErrorText}</span>
              </p>
            ) : null}
          </div>

          {/* Paid by + Date */}
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                for={payerSelectId}
                class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
              >
                {t('expense.paidByLabel')}
              </label>
              <select
                ref={payerSelectRef}
                id={payerSelectId}
                value={draft.payerId}
                onChange={(event) =>
                  handlePayerChange((event.currentTarget as HTMLSelectElement).value)
                }
                aria-invalid={errors.payer ? 'true' : undefined}
                aria-describedby={errors.payer ? payerErrorId : undefined}
                class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-zinc-900 transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 ${
                  errors.payer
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
              {errors.payer ? (
                <p
                  id={payerErrorId}
                  role="alert"
                  class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
                >
                  <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                  <span>{t('expense.errorPayerRequired')}</span>
                </p>
              ) : null}
            </div>

            <div>
              <label
                for={dateInputId}
                class="block text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400"
              >
                {t('expense.dateLabel')}
              </label>
              <input
                ref={dateInputRef}
                id={dateInputId}
                type="date"
                value={draft.date}
                onInput={(event) =>
                  handleDateInput((event.currentTarget as HTMLInputElement).value)
                }
                aria-invalid={errors.date ? 'true' : undefined}
                aria-describedby={errors.date ? dateErrorId : undefined}
                class={`mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-zinc-900 tabular-nums transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-950 dark:text-zinc-50 ${
                  errors.date
                    ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                    : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                }`}
              />
              {errors.date ? (
                <p
                  id={dateErrorId}
                  role="alert"
                  class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
                >
                  <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                  <span>{t('expense.errorDateInvalid')}</span>
                </p>
              ) : null}
            </div>
          </div>

          <ExpenseSplitEditor
            draft={draft}
            errors={errors}
            participantOptions={participantOptions}
            activeParticipantIds={state.activeParticipants.map(
              (participant) => participant.participantId,
            )}
            splitPreview={splitPreview}
            minorUnitDigits={state.minorUnitDigits}
            splitErrorText={splitErrorText}
            splitErrorId={splitErrorId}
            formatName={formatName}
            formatMoney={formatMoneyAmount}
            formatMoneyError={formatMoneyError}
            onSplitModeChange={handleSplitModeChange}
            onSelectAllEqual={handleSelectAllEqual}
            onToggleEqualParticipant={handleToggleEqualParticipant}
            onExactInput={handleExactInput}
            onSharesInput={handleSharesInput}
            onStepShares={handleStepShares}
            splitSectionRef={(element) => {
              splitSectionRef.current = element;
            }}
            exactInputRef={(participantId, element) => {
              exactInputRefs.current[participantId] = element;
            }}
            sharesInputRef={(participantId, element) => {
              sharesInputRefs.current[participantId] = element;
            }}
          />
        </form>
      )}
    </BottomSheet>
  );
}
