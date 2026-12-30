import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { AppShell } from '../components/AppShell';
import { ExpenseSheet } from '../components/ExpenseSheet';
import { GroupSettingsSheet } from '../components/GroupSettingsSheet';
import {
  AlertTriangleIcon,
  ArrowBackIcon,
  ArrowForwardIcon,
  CheckIcon,
  CloseIcon,
  PlusIcon,
  SettingsIcon,
  ShareIcon,
} from '../components/Icons';
import { IdentityModal } from '../components/IdentityModal';
import { useAppServices } from '../context/appContext';
import { SettlementSheet } from '../components/SettlementSheet';
import type { SettlementPrefill } from '../components/settlementValidation';
import { ShareGroupSheet } from '../components/ShareGroupSheet';
import { UndoSnackbar } from '../components/UndoSnackbar';
import {
  createUndoEntryUpsert,
  type DomainEventPayload,
  type Entry,
  type ExpenseEntry,
  type ProjectedExpenseEntry,
  type ProjectedSettlementEntry,
  type SettlementEntry,
} from '../domain';
import { useI18n } from '../i18n';
import type { LoadedGroup, SyncOutcome } from '../sync/engine';
import {
  formatEntryDate,
  formatGroupMoney,
  formatParticipantLabel,
  formatSignedGroupMoney,
  needsIdentitySelection,
  resolveExpenseSplitHint,
  resolveGroupHeaderStatus,
} from './groupViewModel';

export interface GroupScreenProps {
  readonly groupId: string;
  readonly initialLoaded: LoadedGroup;
  readonly initialSyncNeeded: boolean;
  readonly banner?: ComponentChildren;
  readonly onBackToOverview: () => void;
}

type GroupTab = 'expenses' | 'balances';

const GROUP_TABS: readonly GroupTab[] = ['expenses', 'balances'];
const FEED_WINDOW_SIZE = 100;

/**
 * Main group screen with sticky header & tappable sync status, expired read-only banner,
 * mandatory "Who are you?" modal, Expenses/Balances tabs, and group settings sheet.
 */
export function GroupScreen({
  groupId,
  initialLoaded,
  initialSyncNeeded,
  banner,
  onBackToOverview,
}: GroupScreenProps) {
  const { storage, engine } = useAppServices();
  const { locale, t } = useI18n();

  const expensesTabId = useId();
  const balancesTabId = useId();
  const expensesPanelId = useId();
  const balancesPanelId = useId();

  const expensesTabRef = useRef<HTMLButtonElement>(null);
  const balancesTabRef = useRef<HTMLButtonElement>(null);

  const [loaded, setLoaded] = useState<LoadedGroup>(initialLoaded);
  const [activeTab, setActiveTab] = useState<GroupTab>('expenses');
  const [visibleEntryCount, setVisibleEntryCount] = useState(FEED_WINDOW_SIZE);
  const [syncing, setSyncing] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<SyncOutcome | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const [expenseSheet, setExpenseSheet] = useState<
    | { readonly mode: 'closed' }
    | { readonly mode: 'create' }
    | { readonly mode: 'edit'; readonly entry: ProjectedExpenseEntry }
  >({ mode: 'closed' });

  const [settlementSheet, setSettlementSheet] = useState<
    | { readonly mode: 'closed' }
    | { readonly mode: 'create' }
    | { readonly mode: 'prefill'; readonly prefill: SettlementPrefill }
    | { readonly mode: 'edit'; readonly entry: ProjectedSettlementEntry }
  >({ mode: 'closed' });

  const [undoToast, setUndoToast] = useState<{
    readonly id: number;
    readonly entry: Entry;
  } | null>(null);
  const undoToastSeqRef = useRef(0);

  const [corruptWarningCount, setCorruptWarningCount] = useState<number>(
    initialLoaded.skippedCorruptCount,
  );
  const localCorruptDismissedRef = useRef(false);

  const mountedRef = useRef(true);
  const syncRunRef = useRef(0);

  const reloadFromStorage = useCallback(async (): Promise<LoadedGroup | null> => {
    const fresh = await engine.loadGroupState(groupId);
    if (!mountedRef.current || !fresh) {
      return null;
    }
    setLoaded(fresh);
    if (fresh.skippedCorruptCount > 0 && !localCorruptDismissedRef.current) {
      setCorruptWarningCount((prev) => Math.max(prev, fresh.skippedCorruptCount));
    }
    return fresh;
  }, [engine, groupId]);

  const syncAndReload = useCallback(async (): Promise<void> => {
    let current;
    try {
      current = await storage.getGroup(groupId);
    } catch {
      return;
    }
    if (!mountedRef.current || !current || current.status === 'expired') {
      return;
    }

    const runId = syncRunRef.current + 1;
    syncRunRef.current = runId;
    setSyncing(true);

    let outcome: SyncOutcome | null = null;
    try {
      try {
        outcome = await engine.syncGroup(groupId);
      } catch {
        // Unexpected sync errors still trigger a local reload to keep UI consistent.
      }

      if (!mountedRef.current) {
        return;
      }

      try {
        await reloadFromStorage();
      } catch {
        // Keep the last valid local state visible instead of getting stuck in syncing state.
      }

      if (!mountedRef.current) {
        return;
      }

      if (syncRunRef.current === runId && outcome) {
        if (outcome.status === 'synced' && (outcome.skippedCorruptCount ?? 0) > 0) {
          const skipped = outcome.skippedCorruptCount ?? 0;
          setCorruptWarningCount((prev) => prev + skipped);
        }
        setLastOutcome(outcome);
      }
    } finally {
      if (mountedRef.current && syncRunRef.current === runId) {
        setSyncing(false);
      }
    }
  }, [engine, groupId, reloadFromStorage, storage]);

  useEffect(() => {
    mountedRef.current = true;

    if (initialSyncNeeded && initialLoaded.group.status !== 'expired') {
      void syncAndReload();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void syncAndReload();
      }
    };

    const handleOnline = () => {
      void syncAndReload();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [initialLoaded.group.status, initialSyncNeeded, syncAndReload]);

  const mutateWithEvent = useCallback(
    async (payload: DomainEventPayload): Promise<void> => {
      await engine.enqueueGroupEvent(groupId, payload);
      await reloadFromStorage();
      void syncAndReload();
    },
    [engine, groupId, reloadFromStorage, syncAndReload],
  );

  const handleSelectSelfParticipant = useCallback(
    async (participantId: string): Promise<void> => {
      // Re-read the latest persisted group state before writing selfParticipantId so a
      // concurrently deleted participant cannot be selected.
      const fresh = await engine.loadGroupState(groupId);
      if (!mountedRef.current || !fresh) {
        return;
      }

      const isActiveParticipant = fresh.state.activeParticipants.some(
        (participant) => participant.participantId === participantId,
      );
      if (!isActiveParticipant) {
        setLoaded(fresh);
        if (fresh.skippedCorruptCount > 0 && !localCorruptDismissedRef.current) {
          setCorruptWarningCount((prev) => Math.max(prev, fresh.skippedCorruptCount));
        }
        return;
      }

      await storage.updateGroup(groupId, { selfParticipantId: participantId });
      await reloadFromStorage();
    },
    [engine, groupId, reloadFromStorage, storage],
  );

  const handleCreateAndSelectSelf = useCallback(
    async (name: string): Promise<void> => {
      const participantId = crypto.randomUUID();
      await engine.enqueueGroupEvent(groupId, {
        type: 'participant.upsert',
        data: { participantId, name },
      });
      await storage.updateGroup(groupId, { selfParticipantId: participantId });
      await reloadFromStorage();
      void syncAndReload();
    },
    [engine, groupId, reloadFromStorage, storage, syncAndReload],
  );

  const handleRenameGroup = useCallback(
    async (name: string): Promise<void> => {
      await mutateWithEvent({
        type: 'group.meta.update',
        data: { name },
      });
    },
    [mutateWithEvent],
  );

  const handleAddParticipant = useCallback(
    async (name: string): Promise<void> => {
      await mutateWithEvent({
        type: 'participant.upsert',
        data: { participantId: crypto.randomUUID(), name },
      });
    },
    [mutateWithEvent],
  );

  const handleRenameParticipant = useCallback(
    async (participantId: string, name: string): Promise<void> => {
      await mutateWithEvent({
        type: 'participant.upsert',
        data: { participantId, name },
      });
    },
    [mutateWithEvent],
  );

  const handleDeleteParticipant = useCallback(
    async (participantId: string): Promise<void> => {
      const deletingSelf = loaded.group.selfParticipantId === participantId;
      await engine.enqueueGroupEvent(groupId, {
        type: 'participant.delete',
        data: { participantId },
      });

      if (deletingSelf) {
        await storage.updateGroup(groupId, { selfParticipantId: null });
        setSettingsOpen(false);
      }

      await reloadFromStorage();
      void syncAndReload();
    },
    [engine, groupId, loaded.group.selfParticipantId, reloadFromStorage, storage, syncAndReload],
  );

  const handleRemoveGroup = useCallback(async (): Promise<void> => {
    await storage.deleteGroup(groupId);
    onBackToOverview();
  }, [groupId, onBackToOverview, storage]);

  const handleSaveExpense = useCallback(
    async (entry: ExpenseEntry): Promise<void> => {
      await mutateWithEvent({
        type: 'entry.upsert',
        data: entry,
      });
    },
    [mutateWithEvent],
  );

  const showUndoForDeletedEntry = useCallback((entry: Entry) => {
    undoToastSeqRef.current += 1;
    setUndoToast({ id: undoToastSeqRef.current, entry });
  }, []);

  const handleDeleteExpense = useCallback(
    async (entry: ProjectedExpenseEntry): Promise<void> => {
      await mutateWithEvent({
        type: 'entry.delete',
        data: { entryId: entry.entryId },
      });
      showUndoForDeletedEntry(entry);
    },
    [mutateWithEvent, showUndoForDeletedEntry],
  );

  const handleSaveSettlement = useCallback(
    async (entry: SettlementEntry): Promise<void> => {
      await mutateWithEvent({
        type: 'entry.upsert',
        data: entry,
      });
    },
    [mutateWithEvent],
  );

  const handleDeleteSettlement = useCallback(
    async (entry: ProjectedSettlementEntry): Promise<void> => {
      await mutateWithEvent({
        type: 'entry.delete',
        data: { entryId: entry.entryId },
      });
      showUndoForDeletedEntry(entry);
    },
    [mutateWithEvent, showUndoForDeletedEntry],
  );

  const handleUndoDelete = useCallback(async (): Promise<void> => {
    if (!undoToast) {
      return;
    }
    const { id, entry } = undoToast;
    const undoEvent = createUndoEntryUpsert(entry, new Date().toISOString());
    await mutateWithEvent(undoEvent);
    setUndoToast((current) => (current?.id === id ? null : current));
  }, [mutateWithEvent, undoToast]);

  const { group, state, pendingCount } = loaded;
  const isExpired = group.status === 'expired';
  const visibleEntries = state.entries.slice(0, visibleEntryCount);
  const displayName = state.name || group.cachedName || t('home.unnamedGroup');
  const showIdentityModal = needsIdentitySelection(group, state);

  const activeParticipantIds = useMemo(
    () => new Set(state.activeParticipants.map((p) => p.participantId)),
    [state.activeParticipants],
  );

  const activeExpenseEntry = useMemo((): ProjectedExpenseEntry | null => {
    if (expenseSheet.mode !== 'edit') {
      return null;
    }
    const latest = state.entries.find(
      (item): item is ProjectedExpenseEntry =>
        item.kind === 'expense' && item.entryId === expenseSheet.entry.entryId,
    );
    return latest ?? expenseSheet.entry;
  }, [expenseSheet, state.entries]);

  const activeSettlementEntry = useMemo((): ProjectedSettlementEntry | null => {
    if (settlementSheet.mode !== 'edit') {
      return null;
    }
    const latest = state.entries.find(
      (item): item is ProjectedSettlementEntry =>
        item.kind === 'settlement' && item.entryId === settlementSheet.entry.entryId,
    );
    return latest ?? settlementSheet.entry;
  }, [settlementSheet, state.entries]);

  useEffect(() => {
    if (isExpired) {
      setUndoToast(null);
    }
  }, [isExpired]);

  const headerStatus = resolveGroupHeaderStatus({
    groupStatus: group.status,
    pendingCount,
    syncing,
    lastOutcome,
  });

  const headerStatusText = (() => {
    switch (headerStatus.kind) {
      case 'syncing':
        return t('group.statusSyncing');
      case 'expired':
        return t('group.statusExpired');
      case 'conflict':
        return t('group.statusConflict');
      case 'local_pending_offline':
        return t('group.statusLocalPendingOffline');
      case 'local_pending':
        return headerStatus.pendingCount > 0
          ? t('group.statusLocalPendingCount', { count: headerStatus.pendingCount })
          : t('group.statusLocalPending');
      case 'offline':
        return headerStatus.pendingCount > 0
          ? t('group.statusOfflinePendingCount', { count: headerStatus.pendingCount })
          : t('group.statusOffline');
      case 'pending':
        return t('group.statusPendingCount', { count: headerStatus.pendingCount });
      case 'synced':
        return t('group.statusActive');
    }
  })();

  const headerStatusTone = (() => {
    switch (headerStatus.kind) {
      case 'expired':
      case 'conflict':
        return 'text-amber-700 dark:text-amber-400';
      case 'offline':
      case 'local_pending_offline':
      case 'local_pending':
      case 'pending':
        return 'text-amber-700 dark:text-amber-300';
      case 'syncing':
      case 'synced':
        return 'text-zinc-600 dark:text-zinc-400';
    }
  })();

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
          onClick={() => setExpenseSheet({ mode: 'edit', entry })}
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
          onClick={() => setSettlementSheet({ mode: 'edit', entry })}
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
  const selectTabAndFocus = (nextTab: GroupTab) => {
    setActiveTab(nextTab);
    const targetRef = nextTab === 'expenses' ? expensesTabRef : balancesTabRef;
    targetRef.current?.focus();
  };

  const handleTabKeyDown = (event: KeyboardEvent) => {
    const currentIndex = GROUP_TABS.indexOf(activeTab);
    let nextTab: GroupTab | null = null;

    if (event.key === 'ArrowRight') {
      nextTab = GROUP_TABS[(currentIndex + 1) % GROUP_TABS.length] ?? null;
    } else if (event.key === 'ArrowLeft') {
      nextTab = GROUP_TABS[(currentIndex - 1 + GROUP_TABS.length) % GROUP_TABS.length] ?? null;
    } else if (event.key === 'Home') {
      nextTab = GROUP_TABS[0] ?? null;
    } else if (event.key === 'End') {
      nextTab = GROUP_TABS[GROUP_TABS.length - 1] ?? null;
    }

    if (!nextTab) {
      return;
    }

    event.preventDefault();
    selectTabAndFocus(nextTab);
  };

  return (
    <>
      <AppShell
        banner={banner}
        headerStart={
          <button
            type="button"
            onClick={onBackToOverview}
            aria-label={t('group.backAriaLabel')}
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ArrowBackIcon />
          </button>
        }
        headerTitle={<h1 class="truncate">{displayName}</h1>}
        headerSubtitle={
          <span
            class={`flex max-w-full items-center gap-1.5 text-xs font-medium ${headerStatusTone}`}
          >
            {headerStatus.kind === 'syncing' ? (
              <span
                aria-hidden="true"
                class="inline-block size-2.5 animate-spin rounded-full border border-current border-t-transparent"
              />
            ) : null}
            <span class="truncate">{headerStatusText}</span>
          </span>
        }
        headerCenterAction={
          headerStatus.tappable
            ? {
                onClick: () => void syncAndReload(),
                ariaLabel: t('group.syncStatusTapAriaLabel', { status: headerStatusText }),
              }
            : undefined
        }
        headerEnd={
          <>
            {}
            <button
              type="button"
              onClick={() => setShareOpen(true)}
              aria-label={t('group.shareAriaLabel')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <ShareIcon />
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={t('group.settingsAriaLabel')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <SettingsIcon />
            </button>
          </>
        }
        fab={
          activeTab === 'expenses' && !isExpired ? (
            <button
              type="button"
              onClick={() => setExpenseSheet({ mode: 'create' })}
              aria-label={t('group.addExpenseFab')}
              class="inline-flex min-h-14 min-w-14 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-lg transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 active:scale-95 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              <PlusIcon class="size-6" />
            </button>
          ) : undefined
        }
      >
        <div class="space-y-4">
          {isExpired ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p class="font-semibold">{t('group.expiredBannerTitle')}</p>
                <p class="mt-0.5 leading-relaxed">{t('group.expiredBannerBody')}</p>
              </div>
            </div>
          ) : null}

          {corruptWarningCount > 0 ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div class="min-w-0 flex-1">
                <p class="font-semibold">{t('group.corruptEventsBannerTitle')}</p>
                <p class="mt-0.5 leading-relaxed">
                  {corruptWarningCount === 1
                    ? t('group.corruptEventsBannerBodyOne')
                    : t('group.corruptEventsBannerBodyMany', { count: corruptWarningCount })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  localCorruptDismissedRef.current = true;
                  setCorruptWarningCount(0);
                }}
                aria-label={t('group.corruptEventsBannerDismissAriaLabel')}
                class="-mt-1.5 -me-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-amber-800 transition-colors hover:bg-amber-200/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-amber-300 dark:hover:bg-amber-900/50"
              >
                <CloseIcon class="size-4" />
              </button>
            </div>
          ) : null}

          {/* 2-Tab Navigation: Expenses & Balances */}
          <div
            role="tablist"
            aria-label={t('group.tabsAriaLabel')}
            onKeyDown={handleTabKeyDown}
            class="grid grid-cols-2 gap-1 rounded-2xl border border-zinc-200 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-950/70"
          >
            <button
              ref={expensesTabRef}
              id={expensesTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'expenses'}
              aria-controls={expensesPanelId}
              tabIndex={activeTab === 'expenses' ? 0 : -1}
              onClick={() => setActiveTab('expenses')}
              class={`min-h-11 rounded-xl px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                activeTab === 'expenses'
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {t('group.tabExpenses')}
            </button>

            <button
              ref={balancesTabRef}
              id={balancesTabId}
              type="button"
              role="tab"
              aria-selected={activeTab === 'balances'}
              aria-controls={balancesPanelId}
              tabIndex={activeTab === 'balances' ? 0 : -1}
              onClick={() => setActiveTab('balances')}
              class={`min-h-11 rounded-xl px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                activeTab === 'balances'
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {t('group.tabBalances')}
            </button>
          </div>

          {/* Tab 1: Expenses */}
          {activeTab === 'expenses' ? (
            <div
              id={expensesPanelId}
              role="tabpanel"
              aria-labelledby={expensesTabId}
              class="space-y-4"
            >
              {/* Compact Total Expenses bar (excludes settlements) */}
              <div class="flex items-baseline justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
                <span class="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('group.totalExpensesLabel')}
                </span>
                <span class="text-base font-semibold text-zinc-900 tabular-nums dark:text-zinc-50">
                  {formatGroupMoney(
                    state.totalExpenses,
                    state.currencyCode,
                    state.minorUnitDigits,
                    locale,
                  )}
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

                  {group.status === 'local_pending' ? (
                    <p class="mt-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-start text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
                      {t('group.expensesEmptyLocalPendingHint')}
                    </p>
                  ) : null}

                  {}
                  <button
                    type="button"
                    onClick={() => setShareOpen(true)}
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
                      entry.kind === 'expense'
                        ? renderExpenseRow(entry)
                        : renderSettlementRow(entry),
                    )}
                  </ul>
                  {visibleEntries.length < state.entries.length ? (
                    <button
                      type="button"
                      onClick={() =>
                        setVisibleEntryCount((current) =>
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
            </div>
          ) : (
            /* Tab 2: Balances */
            <div
              id={balancesPanelId}
              role="tabpanel"
              aria-labelledby={balancesTabId}
              class="space-y-6 text-start"
            >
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
                      <p class="text-xs text-zinc-600 dark:text-zinc-400">
                        {t('group.allSettledBody')}
                      </p>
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
                              onClick={() =>
                                setSettlementSheet({ mode: 'prefill', prefill: transfer })
                              }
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
                    onClick={() => setSettlementSheet({ mode: 'create' })}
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
                      const isSelf = group.selfParticipantId === item.participantId;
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
            </div>
          )}
        </div>
      </AppShell>

      <IdentityModal
        open={showIdentityModal}
        groupName={displayName}
        participants={state.activeParticipants}
        onSelectParticipant={handleSelectSelfParticipant}
        onCreateAndSelectSelf={handleCreateAndSelectSelf}
        onBackToOverview={onBackToOverview}
      />

      <GroupSettingsSheet
        open={settingsOpen && !showIdentityModal}
        onClose={() => setSettingsOpen(false)}
        group={group}
        state={state}
        onRenameGroup={handleRenameGroup}
        onAddParticipant={handleAddParticipant}
        onRenameParticipant={handleRenameParticipant}
        onDeleteParticipant={handleDeleteParticipant}
        onSetSelfParticipant={handleSelectSelfParticipant}
        onRemoveGroup={handleRemoveGroup}
      />

      <ShareGroupSheet
        open={shareOpen && !showIdentityModal}
        onClose={() => setShareOpen(false)}
        group={group}
        groupName={displayName}
        pendingCount={pendingCount}
        syncing={syncing}
        lastSyncOutcome={lastOutcome}
        onSyncNow={syncAndReload}
      />

      <ExpenseSheet
        open={expenseSheet.mode !== 'closed' && !showIdentityModal}
        onClose={() => setExpenseSheet({ mode: 'closed' })}
        state={state}
        selfParticipantId={group.selfParticipantId}
        isExpired={isExpired}
        entry={activeExpenseEntry}
        onSave={handleSaveExpense}
        onDelete={handleDeleteExpense}
      />

      <SettlementSheet
        open={settlementSheet.mode !== 'closed' && !showIdentityModal}
        onClose={() => setSettlementSheet({ mode: 'closed' })}
        state={state}
        selfParticipantId={group.selfParticipantId}
        isExpired={isExpired}
        entry={activeSettlementEntry}
        prefill={settlementSheet.mode === 'prefill' ? settlementSheet.prefill : null}
        onSave={handleSaveSettlement}
        onDelete={handleDeleteSettlement}
      />

      <UndoSnackbar
        open={undoToast !== null && !showIdentityModal && !isExpired}
        toastId={undoToast?.id ?? 0}
        message={
          undoToast?.entry.kind === 'settlement'
            ? t('undo.settlementDeleted')
            : t('undo.expenseDeleted')
        }
        undoLabel={t('undo.actionButton')}
        dismissAriaLabel={t('undo.dismissAriaLabel')}
        hasFab={activeTab === 'expenses' && !isExpired}
        onUndo={handleUndoDelete}
        onDismiss={() => setUndoToast(null)}
      />
    </>
  );
}
