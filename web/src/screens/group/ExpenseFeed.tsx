import { useMemo, type StateUpdater } from 'preact/hooks';
import { ArrowForwardIcon, ShareIcon } from '../../components/Icons';
import type { GroupState, ProjectedExpenseEntry, ProjectedSettlementEntry } from '../../domain';
import { useI18n } from '../../i18n';
import {
  formatEntryDate,
  formatGroupMoney,
  formatParticipantLabel,
  resolveExpenseSplitHint,
} from '../groupViewModel';

export const FEED_WINDOW_SIZE = 100;

interface ExpenseFeedProps {
  readonly state: Pick<
    GroupState,
    | 'entries'
    | 'totalExpenses'
    | 'currencyCode'
    | 'minorUnitDigits'
    | 'participantsById'
    | 'activeParticipants'
  >;
  readonly isLocalPending: boolean;
  readonly visibleEntryCount: number;
  readonly onVisibleEntryCountChange: (value: StateUpdater<number>) => void;
  readonly onSelectExpense: (entry: ProjectedExpenseEntry) => void;
  readonly onSelectSettlement: (entry: ProjectedSettlementEntry) => void;
  readonly onShare: () => void;
}

export function ExpenseFeed({
  state,
  isLocalPending,
  visibleEntryCount,
  onVisibleEntryCountChange,
  onSelectExpense,
  onSelectSettlement,
  onShare,
}: ExpenseFeedProps) {
  const { locale, t } = useI18n();
  const visibleEntries = state.entries.slice(0, visibleEntryCount);
  const activeParticipantIds = useMemo(
    () => new Set(state.activeParticipants.map((p) => p.participantId)),
    [state.activeParticipants],
  );

  const removedLabel = t('common.removedParticipant');
  const unknownLabel = t('group.unknownParticipant');

  const formatParticipantName = (participantId: string) =>
    formatParticipantLabel(participantId, state.participantsById, removedLabel, unknownLabel);

  const renderExpenseRow = (entry: ProjectedExpenseEntry) => {
    const payerNames = entry.payers.map((payer) => formatParticipantName(payer.participantId));
    const paidByText =
      payerNames.length <= 1
        ? t('group.paidBy', { name: payerNames[0] ?? unknownLabel })
        : t('group.paidByMultiple', { names: payerNames.join(', ') });

    const splitHint = resolveExpenseSplitHint(entry, activeParticipantIds);
    const splitHintText =
      splitHint === null
        ? null
        : splitHint.kind === 'subset'
          ? t('group.splitSubset', {
              included: splitHint.included,
              total: splitHint.total,
            })
          : splitHint.kind === 'custom_count'
            ? t('group.splitCustomCount', { count: splitHint.count })
            : t('group.splitUnequal');

    return (
      <li key={entry.entryId}>
        <button
          type="button"
          onClick={() => onSelectExpense(entry)}
          class="min-h-11 w-full rounded-2xl border border-zinc-200 bg-white px-4 py-3 text-start transition-colors hover:border-zinc-300 hover:bg-zinc-50/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700 dark:hover:bg-zinc-800/60"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                {entry.description}
              </p>
              <p class="mt-0.5 truncate text-xs text-zinc-600 dark:text-zinc-400">
                {paidByText}
                {splitHintText ? ` · ${splitHintText}` : ''}
              </p>
            </div>

            <div class="shrink-0 text-end">
              <p class="text-sm font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
                {formatGroupMoney(entry.amount, state.currencyCode, state.minorUnitDigits, locale)}
              </p>
              <p class="mt-0.5 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {formatEntryDate(entry.date, locale)}
              </p>
            </div>
          </div>
        </button>
      </li>
    );
  };

  const renderSettlementRow = (entry: ProjectedSettlementEntry) => {
    const fromName = formatParticipantName(entry.fromParticipantId);
    const toName = formatParticipantName(entry.toParticipantId);

    return (
      <li key={entry.entryId}>
        <button
          type="button"
          onClick={() => onSelectSettlement(entry)}
          class="min-h-11 w-full rounded-2xl border border-zinc-200/80 bg-zinc-50/90 px-4 py-3 text-start transition-colors hover:border-zinc-300 hover:bg-zinc-100/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800/80 dark:bg-zinc-950/50 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/70"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <ArrowForwardIcon class="size-3.5 shrink-0" />
                <span>{t('group.settlementBadge')}</span>
              </div>
              <p class="mt-0.5 truncate text-sm font-medium text-zinc-800 dark:text-zinc-200">
                {t('group.transferPays', { from: fromName, to: toName })}
              </p>
              {entry.note ? (
                <p class="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">{entry.note}</p>
              ) : null}
            </div>

            <div class="shrink-0 text-end">
              <p class="text-sm font-medium text-zinc-700 tabular-nums dark:text-zinc-300">
                {formatGroupMoney(entry.amount, state.currencyCode, state.minorUnitDigits, locale)}
              </p>
              <p class="mt-0.5 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {formatEntryDate(entry.date, locale)}
              </p>
            </div>
          </div>
        </button>
      </li>
    );
  };

  return (
    <>
      {/* Compact Total Expenses bar (excludes settlements) */}
      <div class="flex items-baseline justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <span class="text-xs font-medium text-zinc-600 dark:text-zinc-400">
          {t('group.totalExpensesLabel')}
        </span>
        <span class="text-base font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
          {formatGroupMoney(state.totalExpenses, state.currencyCode, state.minorUnitDigits, locale)}
        </span>
      </div>

      {state.entries.length === 0 ? (
        <section class="rounded-2xl border border-zinc-200 bg-zinc-50 px-5 py-7 text-center dark:border-zinc-800 dark:bg-zinc-950/50">
          <h2 class="text-base font-semibold text-zinc-900 dark:text-zinc-50">
            {t('group.expensesEmptyTitle')}
          </h2>
          <p class="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            {t('group.expensesEmptyBody')}
          </p>

          {isLocalPending ? (
            <p class="mt-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-start text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
              {t('group.expensesEmptyLocalPendingHint')}
            </p>
          ) : null}

          {}
          <button
            type="button"
            onClick={() => onShare()}
            className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <ShareIcon class="size-4" />
            <span>{t('group.expensesEmptyShareButton')}</span>
          </button>
        </section>
      ) : (
        <>
          <ul class="space-y-2.5">
            {visibleEntries.map((entry) =>
              entry.kind === 'expense' ? renderExpenseRow(entry) : renderSettlementRow(entry),
            )}
          </ul>
          {visibleEntries.length < state.entries.length ? (
            <button
              type="button"
              onClick={() =>
                onVisibleEntryCountChange((current) =>
                  Math.min(current + FEED_WINDOW_SIZE, state.entries.length),
                )
              }
              class="inline-flex min-h-11 w-full items-center justify-center rounded-xl px-4 py-2.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100"
            >
              {t('group.showOlderEntries')}
            </button>
          ) : null}
        </>
      )}
    </>
  );
}
