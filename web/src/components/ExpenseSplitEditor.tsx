import { useI18n } from '../i18n';
import { AlertCircleIcon, CheckIcon, MinusIcon, PlusIcon } from './Icons';
import {
  MAX_SHARE_VALUE,
  parseShareInput,
  type ExpenseFormDraft,
  type ExpenseFormErrors,
  type ExpenseParticipantOption,
  type ExpenseSplitMode,
  type ExpenseSplitPreview,
} from './expenseValidation';

export interface ExpenseSplitEditorProps {
  readonly draft: ExpenseFormDraft;
  readonly errors: ExpenseFormErrors;
  readonly participantOptions: readonly ExpenseParticipantOption[];
  readonly activeParticipantIds: readonly string[];
  readonly splitPreview: ExpenseSplitPreview;
  readonly minorUnitDigits: number;
  readonly splitErrorText: string | null;
  readonly splitErrorId: string;
  readonly formatName: (participantId: string) => string;
  readonly formatMoney: (amount: number) => string;
  readonly formatMoneyError: (code: import('../domain').MoneyParseErrorCode) => string;
  readonly onSplitModeChange: (mode: ExpenseSplitMode) => void;
  readonly onSelectAllEqual: () => void;
  readonly onToggleEqualParticipant: (participantId: string) => void;
  readonly onExactInput: (participantId: string, value: string) => void;
  readonly onSharesInput: (participantId: string, value: string) => void;
  readonly onStepShares: (participantId: string, delta: number) => void;
  readonly splitSectionRef: (element: HTMLDivElement | null) => void;
  readonly exactInputRef: (participantId: string, element: HTMLInputElement | null) => void;
  readonly sharesInputRef: (participantId: string, element: HTMLInputElement | null) => void;
}

const SPLIT_MODES: readonly ExpenseSplitMode[] = ['equal', 'exact', 'shares'];

export function ExpenseSplitEditor({
  draft,
  errors,
  participantOptions,
  activeParticipantIds,
  splitPreview,
  minorUnitDigits,
  splitErrorText,
  splitErrorId,
  formatName,
  formatMoney,
  formatMoneyError,
  onSplitModeChange,
  onSelectAllEqual,
  onToggleEqualParticipant,
  onExactInput,
  onSharesInput,
  onStepShares,
  splitSectionRef,
  exactInputRef,
  sharesInputRef,
}: ExpenseSplitEditorProps) {
  const { t } = useI18n();
  const equalSelectedSet = new Set(draft.equalSelectedIds);
  const allActiveSelected =
    activeParticipantIds.length > 0 &&
    activeParticipantIds.every((participantId) => equalSelectedSet.has(participantId));
  const amountInputMode = minorUnitDigits === 0 ? 'numeric' : 'decimal';
  const amountPlaceholder =
    minorUnitDigits === 0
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

  return (
    <div ref={splitSectionRef} tabIndex={-1} class="space-y-3 outline-none">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold tracking-wider text-zinc-600 uppercase dark:text-zinc-400">
          {t('expense.splitLabel')}
        </span>

        {draft.splitMode === 'equal' && !allActiveSelected ? (
          <button
            type="button"
            onClick={onSelectAllEqual}
            class="min-h-11 rounded-lg px-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
          >
            {t('expense.equalSelectAll')}
          </button>
        ) : null}
      </div>

      <div
        role="radiogroup"
        aria-label={t('expense.splitModeAriaLabel')}
        class="grid grid-cols-3 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-800 dark:bg-zinc-950"
      >
        {SPLIT_MODES.map((mode) => {
          const active = draft.splitMode === mode;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onSplitModeChange(mode)}
              class={`min-h-11 rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                active
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {splitModeLabel(mode)}
            </button>
          );
        })}
      </div>

      {splitPreview.mode === 'equal' && splitPreview.allocationsById.size > 0 ? (
        <p class="text-xs font-medium text-zinc-600 tabular-nums dark:text-zinc-400">
          {splitPreview.minAmount === splitPreview.maxAmount
            ? t('expense.equalSummarySingle', {
                amount: formatMoney(splitPreview.minAmount),
              })
            : t('expense.equalSummaryRange', {
                min: formatMoney(splitPreview.minAmount),
                max: formatMoney(splitPreview.maxAmount),
              })}
        </p>
      ) : null}

      {splitPreview.mode === 'exact' ? (
        <div class="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/90 px-3 py-2 text-xs font-medium tabular-nums dark:border-zinc-800 dark:bg-zinc-950/60">
          <span class="text-zinc-600 dark:text-zinc-400">
            {t('expense.exactSumLabel', {
              amount: formatMoney(splitPreview.enteredSum),
            })}
          </span>
          {splitPreview.remaining === 0 ? (
            <span class="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
              <CheckIcon class="size-3.5" />
              <span>{t('expense.exactMatched')}</span>
            </span>
          ) : splitPreview.remaining !== null && splitPreview.remaining > 0 ? (
            <span class="font-semibold text-amber-700 dark:text-amber-400">
              {t('expense.exactRemaining', {
                amount: formatMoney(splitPreview.remaining),
              })}
            </span>
          ) : splitPreview.remaining !== null && splitPreview.remaining < 0 ? (
            <span class="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-400">
              <AlertCircleIcon class="size-3.5" />
              <span>
                {t('expense.exactOver', {
                  amount: formatMoney(Math.abs(splitPreview.remaining)),
                })}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      {splitPreview.mode === 'shares' && splitPreview.allRowsValid ? (
        <p class="text-xs font-medium text-zinc-600 tabular-nums dark:text-zinc-400">
          {t('expense.sharesTotalLabel', { count: splitPreview.totalShares })}
        </p>
      ) : null}

      {splitErrorText ? (
        <p
          id={splitErrorId}
          role="alert"
          class="flex items-start gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-300"
        >
          <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
          <span>{splitErrorText}</span>
        </p>
      ) : null}

      {draft.splitMode === 'equal' ? (
        <ul class="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/40">
          {participantOptions.map((option) => {
            const checked = equalSelectedSet.has(option.participantId);
            const previewAmount =
              splitPreview.mode === 'equal'
                ? splitPreview.allocationsById.get(option.participantId)
                : undefined;

            return (
              <li key={option.participantId}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  onClick={() => onToggleEqualParticipant(option.participantId)}
                  class="flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-start transition-colors hover:bg-zinc-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-zinc-800/50"
                >
                  <span class="flex min-w-0 items-center gap-3">
                    <span
                      aria-hidden="true"
                      class={`flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                        checked
                          ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                          : 'border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900'
                      }`}
                    >
                      {checked ? <CheckIcon class="size-3.5" /> : null}
                    </span>
                    <span
                      class={`truncate text-sm font-medium ${
                        checked
                          ? 'text-zinc-900 dark:text-zinc-100'
                          : 'text-zinc-500 dark:text-zinc-400'
                      }`}
                    >
                      {formatName(option.participantId)}
                    </span>
                  </span>

                  {previewAmount !== undefined ? (
                    <span class="shrink-0 text-xs font-semibold text-zinc-700 tabular-nums dark:text-zinc-300">
                      {formatMoney(previewAmount)}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {draft.splitMode === 'exact' ? (
        <ul class="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/40">
          {participantOptions.map((option) => {
            const id = option.participantId;
            const name = formatName(id);
            const rowErrorCode = errors.exactRowErrors[id];
            const rowErrorText = rowErrorCode ? formatMoneyError(rowErrorCode) : null;
            const rowErrorId = `${splitErrorId}-exact-${id}`;

            return (
              <li key={id} class="px-3.5 py-2.5">
                <div class="flex items-center justify-between gap-3">
                  <span class="min-w-0 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {name}
                  </span>
                  <input
                    ref={(el) => exactInputRef(id, el)}
                    type="text"
                    inputMode={amountInputMode}
                    autocomplete="off"
                    placeholder={amountPlaceholder}
                    value={draft.exactInputs[id] ?? ''}
                    onInput={(event) =>
                      onExactInput(id, (event.currentTarget as HTMLInputElement).value)
                    }
                    aria-label={t('expense.exactRowAriaLabel', { name })}
                    aria-invalid={rowErrorText ? 'true' : undefined}
                    aria-describedby={rowErrorText ? rowErrorId : undefined}
                    class={`min-h-11 w-28 shrink-0 rounded-xl border bg-white px-3 py-2 text-end text-sm font-medium text-zinc-900 tabular-nums transition-colors placeholder:text-zinc-400 focus:outline-2 focus:outline-offset-0 dark:bg-zinc-900 dark:text-zinc-50 dark:placeholder:text-zinc-600 ${
                      rowErrorText
                        ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                        : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                    }`}
                  />
                </div>
                {rowErrorText ? (
                  <p
                    id={rowErrorId}
                    role="alert"
                    class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
                  >
                    <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                    <span>{rowErrorText}</span>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {draft.splitMode === 'shares' ? (
        <ul class="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/40">
          {participantOptions.map((option) => {
            const id = option.participantId;
            const name = formatName(id);
            const rawShare = draft.sharesInputs[id] ?? '0';
            const parsedShare = parseShareInput(rawShare);
            const currentShares = parsedShare.ok ? parsedShare.shares : 0;
            const rowInvalid = errors.sharesRowErrors[id] !== undefined;
            const rowErrorId = `${splitErrorId}-shares-${id}`;
            const previewAmount =
              splitPreview.mode === 'shares' ? splitPreview.allocationsById.get(id) : undefined;

            return (
              <li key={id} class="px-3.5 py-2.5">
                <div class="flex items-center justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <p
                      class={`truncate text-sm font-medium ${
                        currentShares > 0
                          ? 'text-zinc-900 dark:text-zinc-100'
                          : 'text-zinc-500 dark:text-zinc-400'
                      }`}
                    >
                      {name}
                    </p>
                    {previewAmount !== undefined ? (
                      <p class="mt-0.5 text-xs font-medium text-zinc-600 tabular-nums dark:text-zinc-400">
                        {formatMoney(previewAmount)}
                      </p>
                    ) : null}
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onStepShares(id, -1)}
                      disabled={currentShares <= 0}
                      aria-label={t('expense.sharesDecreaseAriaLabel', { name })}
                      class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-zinc-300 bg-white text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <MinusIcon class="size-4" />
                    </button>

                    <input
                      ref={(el) => sharesInputRef(id, el)}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autocomplete="off"
                      value={rawShare}
                      onInput={(event) =>
                        onSharesInput(id, (event.currentTarget as HTMLInputElement).value)
                      }
                      aria-label={t('expense.sharesInputAriaLabel', { name })}
                      aria-invalid={rowInvalid ? 'true' : undefined}
                      aria-describedby={rowInvalid ? rowErrorId : undefined}
                      class={`min-h-11 w-14 rounded-xl border bg-white px-2 py-2 text-center text-sm font-semibold text-zinc-900 tabular-nums transition-colors focus:outline-2 focus:outline-offset-0 dark:bg-zinc-900 dark:text-zinc-50 ${
                        rowInvalid
                          ? 'border-rose-500 focus:outline-rose-500 dark:border-rose-500'
                          : 'border-zinc-300 focus:border-emerald-500 focus:outline-emerald-500 dark:border-zinc-700'
                      }`}
                    />

                    <button
                      type="button"
                      onClick={() => onStepShares(id, 1)}
                      disabled={currentShares >= MAX_SHARE_VALUE}
                      aria-label={t('expense.sharesIncreaseAriaLabel', { name })}
                      class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-zinc-300 bg-white text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <PlusIcon class="size-4" />
                    </button>
                  </div>
                </div>

                {rowInvalid ? (
                  <p
                    id={rowErrorId}
                    role="alert"
                    class="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400"
                  >
                    <AlertCircleIcon class="mt-0.5 size-3.5 shrink-0" />
                    <span>{t('expense.errorSharesInvalid')}</span>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
