import { CheckIcon } from '../../components/Icons';
import type { GroupState, SuggestedTransfer } from '../../domain';
import { useI18n } from '../../i18n';
import {
  formatGroupMoney,
  formatParticipantLabel,
  formatSignedGroupMoney,
} from '../groupViewModel';

interface BalancesPanelProps {
  readonly state: Pick<
    GroupState,
    'settlements' | 'balances' | 'participantsById' | 'currencyCode' | 'minorUnitDigits'
  >;
  readonly selfParticipantId?: string;
  readonly isExpired: boolean;
  readonly onSettle: (transfer: SuggestedTransfer) => void;
  readonly onCreateSettlement: () => void;
}

export function BalancesPanel({
  state,
  selfParticipantId,
  isExpired,
  onSettle,
  onCreateSettlement,
}: BalancesPanelProps) {
  const { locale, t } = useI18n();
  const removedLabel = t('common.removedParticipant');
  const unknownLabel = t('group.unknownParticipant');
  const formatParticipantName = (participantId: string) =>
    formatParticipantLabel(participantId, state.participantsById, removedLabel, unknownLabel);

  return (
    <>
      {/* Section 1: Suggested settlements */}
      <section aria-label={t('group.settlementsHeading')} class="space-y-3">
        <h2 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
          {t('group.settlementsHeading')}
        </h2>

        {state.settlements.length === 0 ? (
          <div class="flex items-center gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
            <div class="flex size-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300">
              <CheckIcon class="size-4" />
            </div>
            <div class="min-w-0">
              <p class="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                {t('group.allSettledTitle')}
              </p>
              <p class="text-xs text-zinc-600 dark:text-zinc-400">{t('group.allSettledBody')}</p>
            </div>
          </div>
        ) : (
          <ul class="space-y-2">
            {state.settlements.map((transfer) => {
              const fromName = formatParticipantName(transfer.fromParticipantId);
              const toName = formatParticipantName(transfer.toParticipantId);
              return (
                <li
                  key={`${transfer.fromParticipantId}->${transfer.toParticipantId}`}
                  class="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {t('group.transferPays', { from: fromName, to: toName })}
                    </p>
                    <p class="mt-0.5 text-sm font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
                      {formatGroupMoney(
                        transfer.amount,
                        state.currencyCode,
                        state.minorUnitDigits,
                        locale,
                      )}
                    </p>
                  </div>

                  {!isExpired ? (
                    <button
                      type="button"
                      onClick={() => onSettle(transfer)}
                      class="min-h-11 shrink-0 rounded-xl border border-emerald-600/40 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70"
                    >
                      {t('group.settleButton')}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {!isExpired ? (
          <button
            type="button"
            onClick={() => onCreateSettlement()}
            class="min-h-11 w-full rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            {t('group.recordCustomSettlementButton')}
          </button>
        ) : null}
      </section>

      {/* Section 2: Balances by participant */}
      <section aria-label={t('group.balancesHeading')} class="space-y-3">
        <h2 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
          {t('group.balancesHeading')}
        </h2>

        {state.balances.length === 0 ? (
          <p class="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-4 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/50 dark:text-zinc-400">
            {t('group.balancesEmpty')}
          </p>
        ) : (
          <ul class="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {state.balances.map((item) => {
              const participant = state.participantsById.get(item.participantId);
              const isSelf = selfParticipantId === item.participantId;
              const isDeleted = participant?.deleted ?? false;
              const name = participant?.name ?? unknownLabel;

              const amountColor =
                item.balance > 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : item.balance < 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-zinc-500 dark:text-zinc-400';

              return (
                <li
                  key={item.participantId}
                  class="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div class="flex min-w-0 flex-1 items-center gap-2">
                    <span class="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {name}
                    </span>
                    {isSelf ? (
                      <span class="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                        {t('common.you')}
                      </span>
                    ) : null}
                    {isDeleted ? (
                      <span class="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                        ({removedLabel})
                      </span>
                    ) : null}
                  </div>

                  <span
                    class={`shrink-0 text-end text-sm font-semibold tabular-nums ${amountColor}`}
                  >
                    {formatSignedGroupMoney(
                      item.balance,
                      state.currencyCode,
                      state.minorUnitDigits,
                      locale,
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
