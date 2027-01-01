import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { AppShell } from '../components/AppShell';
import { ExpenseSheet } from '../components/ExpenseSheet';
import { GroupSettingsSheet } from '../components/GroupSettingsSheet';
import {
  AlertTriangleIcon,
  ArrowBackIcon,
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
import { StaleSyncError, StorageError } from '../storage';
import type {
  HistoryBuildProgress,
  InstanceLimits,
  LoadedGroup,
  SyncOutcome,
} from '../sync/engine';
import { needsIdentitySelection, resolveGroupHeaderStatus } from './groupViewModel';
import { resolveLifecycleWarning } from './lifecycleWarnings';
import { BalancesPanel } from './group/BalancesPanel';
import { ExpenseFeed, FEED_WINDOW_SIZE } from './group/ExpenseFeed';

export interface GroupScreenProps {
  readonly groupId: string;
  readonly initialLoaded: LoadedGroup;
  readonly initialSyncNeeded: boolean;
  readonly banner?: ComponentChildren;
  readonly limits: InstanceLimits;
  readonly onBackToOverview: () => void;
}

type GroupTab = 'expenses' | 'balances';

const GROUP_TABS: readonly GroupTab[] = ['expenses', 'balances'];

/**
 * Main group screen with sticky header & tappable sync status, expired read-only banner,
 * mandatory "Who are you?" modal, Expenses/Balances tabs, and group settings sheet.
 */
export function GroupScreen({
  groupId,
  initialLoaded,
  initialSyncNeeded,
  banner,
  limits,
  onBackToOverview,
}: GroupScreenProps) {
  const { storage, engine } = useAppServices();
  const { t } = useI18n();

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
  const [historyProgress, setHistoryProgress] = useState<HistoryBuildProgress | null>(null);
  const [lastOutcome, setLastOutcome] = useState<SyncOutcome | null>(null);
  const [operationFailed, setOperationFailed] = useState(false);
  const [locksUnsupported, setLocksUnsupported] = useState(false);
  const [settingsGeneration, setSettingsGeneration] = useState<number | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [staleEdit, setStaleEdit] = useState(false);
  const [identitySession, setIdentitySession] = useState(0);

  const [expenseSheet, setExpenseSheet] = useState<
    | { readonly mode: 'closed' }
    | { readonly mode: 'create'; readonly generation: number }
    | { readonly mode: 'edit'; readonly generation: number; readonly entry: ProjectedExpenseEntry }
  >({ mode: 'closed' });

  const [settlementSheet, setSettlementSheet] = useState<
    | { readonly mode: 'closed' }
    | { readonly mode: 'create'; readonly generation: number }
    | { readonly mode: 'prefill'; readonly generation: number; readonly prefill: SettlementPrefill }
    | {
        readonly mode: 'edit';
        readonly generation: number;
        readonly entry: ProjectedSettlementEntry;
      }
  >({ mode: 'closed' });

  const [undoToast, setUndoToast] = useState<{
    readonly id: number;
    readonly entry: Entry;
    readonly generation: number;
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
    if (!mountedRef.current) {
      return null;
    }
    if (!fresh) {
      onBackToOverview();
      return null;
    }
    setLoaded(fresh);
    if (fresh.skippedCorruptCount > 0 && !localCorruptDismissedRef.current) {
      setCorruptWarningCount((prev) => Math.max(prev, fresh.skippedCorruptCount));
    }
    return fresh;
  }, [engine, groupId, onBackToOverview]);

  const syncAndReload = useCallback(async (): Promise<void> => {
    const runId = syncRunRef.current + 1;
    syncRunRef.current = runId;

    let current;
    try {
      current = await storage.getGroup(groupId);
    } catch {
      if (mountedRef.current && syncRunRef.current === runId) {
        setOperationFailed(true);
        setLastOutcome(null);
      }
      return;
    }
    if (!mountedRef.current || syncRunRef.current !== runId) {
      return;
    }
    if (!current) {
      onBackToOverview();
      return;
    }
    if (current.status === 'expired') {
      return;
    }

    setSyncing(true);
    setOperationFailed(false);
    setLocksUnsupported(false);

    let outcome: SyncOutcome | null = null;
    let reloadFailed = false;
    try {
      try {
        outcome = await engine.syncGroup(groupId);
      } catch (error) {
        // Unexpected sync errors still trigger a local reload to keep UI consistent.
        if (mountedRef.current && syncRunRef.current === runId) {
          setOperationFailed(true);
          setLocksUnsupported(error instanceof StorageError && error.code === 'locks_unsupported');
          setLastOutcome(null);
        }
      }

      if (!mountedRef.current) {
        return;
      }

      try {
        await reloadFromStorage();
      } catch {
        // Keep the last valid local state visible instead of getting stuck in syncing state.
        if (mountedRef.current && syncRunRef.current === runId) {
          reloadFailed = true;
          setOperationFailed(true);
          setLastOutcome(null);
        }
      }

      if (!mountedRef.current) {
        return;
      }

      if (syncRunRef.current === runId && outcome && !reloadFailed) {
        if (outcome.status === 'synced' && (outcome.skippedCorruptCount ?? 0) > 0) {
          const skipped = outcome.skippedCorruptCount ?? 0;
          setCorruptWarningCount((prev) => Math.max(prev, skipped));
        }
        setOperationFailed(false);
        setLastOutcome(outcome);
      }
    } finally {
      if (mountedRef.current && syncRunRef.current === runId) {
        setSyncing(false);
      }
    }
  }, [engine, groupId, onBackToOverview, reloadFromStorage, storage]);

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

  useEffect(
    () =>
      engine.subscribeGroupChanges((changedGroupId) => {
        if (changedGroupId === groupId) {
          void reloadFromStorage();
        }
      }),
    [engine, groupId, reloadFromStorage],
  );

  useEffect(
    () =>
      engine.subscribeHistoryProgress((changedGroupId, progress) => {
        if (changedGroupId === groupId) {
          setHistoryProgress(progress);
        }
      }),
    [engine, groupId],
  );

  const runGroupEdit = useCallback(
    async (action: () => Promise<void>): Promise<void> => {
      try {
        await action();
      } catch (error) {
        if (error instanceof StaleSyncError) {
          setSettingsGeneration(null);
          setExpenseSheet({ mode: 'closed' });
          setSettlementSheet({ mode: 'closed' });
          setUndoToast(null);
          setStaleEdit(true);
          await reloadFromStorage();
          setIdentitySession((session) => session + 1);
        }
        throw error;
      }
    },
    [reloadFromStorage],
  );

  const mutateWithEvent = useCallback(
    async (payload: DomainEventPayload, generation: number): Promise<void> => {
      await runGroupEdit(async () => {
        await engine.enqueueGroupEvent(groupId, payload, generation);
      });
      await reloadFromStorage();
      void syncAndReload();
    },
    [engine, groupId, reloadFromStorage, runGroupEdit, syncAndReload],
  );

  const handleSelectSelfParticipant = useCallback(
    async (participantId: string, generation: number): Promise<void> =>
      runGroupEdit(async () => {
        // Re-read the latest persisted group state before writing selfParticipantId so a
        // concurrently deleted participant cannot be selected.
        const fresh = await engine.loadGroupState(groupId);
        if (!mountedRef.current) {
          return;
        }
        if (!fresh) {
          onBackToOverview();
          return;
        }
        if ((fresh.group.historyGeneration ?? 0) !== generation) {
          throw new StaleSyncError();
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

        const updated = await storage.updateGroupForHistory(groupId, generation, {
          selfParticipantId: participantId,
        });
        if (!updated) throw new StaleSyncError();
        await reloadFromStorage();
      }),
    [engine, groupId, onBackToOverview, reloadFromStorage, runGroupEdit, storage],
  );

  const handleCreateAndSelectSelf = useCallback(
    async (name: string, generation: number): Promise<void> => {
      const participantId = crypto.randomUUID();
      await runGroupEdit(async () => {
        await engine.enqueueGroupEvent(
          groupId,
          {
            type: 'participant.upsert',
            data: { participantId, name },
          },
          generation,
          { selfParticipantId: participantId },
        );
      });
      await reloadFromStorage();
      void syncAndReload();
    },
    [engine, groupId, reloadFromStorage, runGroupEdit, syncAndReload],
  );

  const handleRenameGroup = useCallback(
    async (name: string): Promise<void> => {
      if (settingsGeneration === null) throw new Error('Settings are not open.');
      await mutateWithEvent(
        {
          type: 'group.meta.update',
          data: { name },
        },
        settingsGeneration,
      );
    },
    [mutateWithEvent, settingsGeneration],
  );

  const handleAddParticipant = useCallback(
    async (name: string): Promise<void> => {
      if (settingsGeneration === null) throw new Error('Settings are not open.');
      await mutateWithEvent(
        {
          type: 'participant.upsert',
          data: { participantId: crypto.randomUUID(), name },
        },
        settingsGeneration,
      );
    },
    [mutateWithEvent, settingsGeneration],
  );

  const handleRenameParticipant = useCallback(
    async (participantId: string, name: string): Promise<void> => {
      if (settingsGeneration === null) throw new Error('Settings are not open.');
      await mutateWithEvent(
        {
          type: 'participant.upsert',
          data: { participantId, name },
        },
        settingsGeneration,
      );
    },
    [mutateWithEvent, settingsGeneration],
  );

  const handleDeleteParticipant = useCallback(
    async (participantId: string): Promise<void> => {
      const deletingSelf = loaded.group.selfParticipantId === participantId;
      if (settingsGeneration === null) throw new Error('Settings are not open.');
      await runGroupEdit(async () => {
        await engine.enqueueGroupEvent(
          groupId,
          {
            type: 'participant.delete',
            data: { participantId },
          },
          settingsGeneration,
          deletingSelf ? { selfParticipantId: null } : undefined,
        );
      });

      if (deletingSelf) {
        setSettingsGeneration(null);
      }

      await reloadFromStorage();
      void syncAndReload();
    },
    [
      engine,
      groupId,
      loaded.group.selfParticipantId,
      reloadFromStorage,
      runGroupEdit,
      settingsGeneration,
      syncAndReload,
    ],
  );

  const handleRemoveGroup = useCallback(async (): Promise<void> => {
    await storage.deleteGroup(groupId);
    onBackToOverview();
  }, [groupId, onBackToOverview, storage]);

  const handleSaveExpense = useCallback(
    async (entry: ExpenseEntry): Promise<void> => {
      if (expenseSheet.mode === 'closed') throw new Error('Expense sheet is not open.');
      await mutateWithEvent(
        {
          type: 'entry.upsert',
          data: entry,
        },
        expenseSheet.generation,
      );
    },
    [expenseSheet, mutateWithEvent],
  );

  const showUndoForDeletedEntry = useCallback((entry: Entry, generation: number) => {
    undoToastSeqRef.current += 1;
    setUndoToast({ id: undoToastSeqRef.current, entry, generation });
  }, []);

  const handleDeleteExpense = useCallback(
    async (entry: ProjectedExpenseEntry): Promise<void> => {
      if (expenseSheet.mode === 'closed') throw new Error('Expense sheet is not open.');
      await mutateWithEvent(
        {
          type: 'entry.delete',
          data: { entryId: entry.entryId },
        },
        expenseSheet.generation,
      );
      showUndoForDeletedEntry(entry, expenseSheet.generation);
    },
    [expenseSheet, mutateWithEvent, showUndoForDeletedEntry],
  );

  const handleSaveSettlement = useCallback(
    async (entry: SettlementEntry): Promise<void> => {
      if (settlementSheet.mode === 'closed') throw new Error('Settlement sheet is not open.');
      await mutateWithEvent(
        {
          type: 'entry.upsert',
          data: entry,
        },
        settlementSheet.generation,
      );
    },
    [mutateWithEvent, settlementSheet],
  );

  const handleDeleteSettlement = useCallback(
    async (entry: ProjectedSettlementEntry): Promise<void> => {
      if (settlementSheet.mode === 'closed') throw new Error('Settlement sheet is not open.');
      await mutateWithEvent(
        {
          type: 'entry.delete',
          data: { entryId: entry.entryId },
        },
        settlementSheet.generation,
      );
      showUndoForDeletedEntry(entry, settlementSheet.generation);
    },
    [mutateWithEvent, settlementSheet, showUndoForDeletedEntry],
  );

  const handleUndoDelete = useCallback(async (): Promise<void> => {
    if (!undoToast) {
      return;
    }
    const { id, entry, generation } = undoToast;
    const undoEvent = createUndoEntryUpsert(entry, new Date().toISOString());
    await mutateWithEvent(undoEvent, generation);
    setUndoToast((current) => (current?.id === id ? null : current));
  }, [mutateWithEvent, undoToast]);

  const { group, state, pendingCount } = loaded;
  const historyGeneration = group.historyGeneration ?? 0;
  const isExpired = group.status === 'expired';
  const isReadOnly =
    isExpired || group.serverLimitReached === true || group.rebuildRequired === true;
  const lifecycleWarning = resolveLifecycleWarning(group, limits, Date.now());
  const displayName = state.name || group.cachedName || t('home.unnamedGroup');
  const showIdentityModal = needsIdentitySelection(group, state);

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

  const previousGenerationRef = useRef(historyGeneration);
  useEffect(() => {
    if (previousGenerationRef.current === historyGeneration) return;
    previousGenerationRef.current = historyGeneration;
    if (
      settingsGeneration !== null ||
      expenseSheet.mode !== 'closed' ||
      settlementSheet.mode !== 'closed' ||
      showIdentityModal
    ) {
      setStaleEdit(true);
    }
    setSettingsGeneration(null);
    setExpenseSheet({ mode: 'closed' });
    setSettlementSheet({ mode: 'closed' });
    setUndoToast(null);
  }, [
    historyGeneration,
    settingsGeneration,
    expenseSheet.mode,
    settlementSheet.mode,
    showIdentityModal,
  ]);

  useEffect(() => {
    if (isReadOnly) {
      setUndoToast(null);
    }
  }, [isReadOnly]);

  const headerStatus = resolveGroupHeaderStatus({
    groupStatus: group.status,
    serverLimitReached: group.serverLimitReached,
    blockedBatchEventIds: group.blockedBatchEventIds,
    pendingCount,
    syncing,
    lastOutcome,
    operationFailed,
  });

  const headerStatusText = (() => {
    switch (headerStatus.kind) {
      case 'syncing':
        return t('group.statusSyncing');
      case 'expired':
        return t('group.statusExpired');
      case 'event_limit':
        return headerStatus.pendingCount > 0
          ? t('group.statusEventLimitPending', { count: headerStatus.pendingCount })
          : t('group.statusEventLimit');
      case 'batch_blocked':
        return t('group.statusBatchBlocked', { count: headerStatus.pendingCount });
      case 'failed':
        return headerStatus.pendingCount > 0
          ? t('group.statusFailedPendingCount', { count: headerStatus.pendingCount })
          : t('group.statusFailed');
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
      case 'event_limit':
      case 'batch_blocked':
        return 'text-amber-700 dark:text-amber-400';
      case 'failed':
        return 'text-red-700 dark:text-red-400';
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

  return group.rebuildRequired ? (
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
      headerTitle={<h1>{t('group.historyRebuildTitle')}</h1>}
    >
      <div class="mx-auto max-w-lg space-y-4 py-10 text-center">
        <div class="flex justify-center">
          <span
            role="status"
            aria-label={
              syncing ? t('group.historyRebuildRetrying') : t('group.historyRebuildTitle')
            }
            class="size-8 animate-spin rounded-full border-2 border-zinc-300 border-t-emerald-500 dark:border-zinc-700 dark:border-t-emerald-400"
          />
        </div>
        <p class="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          {t('group.historyRebuildBody')}
        </p>
        {historyProgress ? (
          <p role="status" aria-live="polite" class="text-sm text-zinc-600 dark:text-zinc-400">
            {historyProgress.totalEvents !== undefined
              ? t('group.historyRebuildProgress', {
                  processed: historyProgress.processedEvents,
                  total: historyProgress.totalEvents,
                })
              : t('group.historyRebuildProgressUnknown', {
                  processed: historyProgress.processedEvents,
                })}
          </p>
        ) : null}
        {!syncing && (operationFailed || lastOutcome?.status === 'offline_or_error') ? (
          <p role="status" class="text-sm text-amber-800 dark:text-amber-300">
            {locksUnsupported
              ? t('linkStatus.unsupportedBrowserBody')
              : t('group.historyRebuildRetryHint')}
          </p>
        ) : null}
        <button
          type="button"
          disabled={syncing}
          onClick={() => void syncAndReload()}
          class="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {syncing ? t('group.historyRebuildRetrying') : t('group.historyRebuildRetry')}
        </button>
      </div>
    </AppShell>
  ) : (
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
              onClick={() => setSettingsGeneration(historyGeneration)}
              aria-label={t('group.settingsAriaLabel')}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <SettingsIcon />
            </button>
          </>
        }
        fab={
          activeTab === 'expenses' && !isReadOnly ? (
            <button
              type="button"
              onClick={() => setExpenseSheet({ mode: 'create', generation: historyGeneration })}
              aria-label={t('group.addExpenseFab')}
              class="inline-flex min-h-14 min-w-14 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-lg transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 active:scale-95 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              <PlusIcon class="size-6" />
            </button>
          ) : undefined
        }
      >
        <div class="space-y-4">
          {locksUnsupported ? (
            <div
              role="alert"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <p>{t('linkStatus.unsupportedBrowserBody')}</p>
            </div>
          ) : null}
          {staleEdit ? (
            <div
              role="alert"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <p class="min-w-0 flex-1 leading-relaxed">{t('group.staleEditNotice')}</p>
              <button
                type="button"
                aria-label={t('group.staleEditDismissAriaLabel')}
                onClick={() => setStaleEdit(false)}
                class="inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg text-amber-800 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 dark:text-amber-200 dark:hover:bg-amber-900/50"
              >
                <CloseIcon class="size-4" />
              </button>
            </div>
          ) : null}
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

          {group.serverLimitReached ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p class="font-semibold">{t('group.eventLimitBannerTitle')}</p>
                <p class="mt-0.5 leading-relaxed">{t('group.eventLimitBannerBody')}</p>
                {pendingCount > 0 ? (
                  <p class="mt-1 leading-relaxed">
                    {t('group.eventLimitPendingNotice', { count: pendingCount })}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          {!group.serverLimitReached && group.blockedBatchEventIds?.length && pendingCount > 0 ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p class="font-semibold">{t('group.batchBlockedTitle')}</p>
                <p class="mt-0.5 leading-relaxed">{t('group.batchBlockedBody')}</p>
              </div>
            </div>
          ) : null}

          {typeof group.historyResetDiscardedCount === 'number' ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div class="min-w-0 flex-1">
                <p class="font-semibold">{t('group.historyResetNoticeTitle')}</p>
                <p class="mt-0.5 leading-relaxed">
                  {group.historyResetDiscardedCount > 0
                    ? t('group.historyResetNoticeBody', {
                        count: group.historyResetDiscardedCount,
                      })
                    : t('group.historyResetNoticeBodyNone')}
                </p>
              </div>
              <button
                type="button"
                aria-label={t('group.historyResetNoticeDismissAriaLabel')}
                onClick={() => {
                  void storage.clearHistoryResetNotice(groupId).then(reloadFromStorage);
                }}
                class="inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg text-amber-800 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 dark:text-amber-200 dark:hover:bg-amber-900/50"
              >
                <CloseIcon class="size-4" />
              </button>
            </div>
          ) : null}

          {!isReadOnly && lifecycleWarning ? (
            <div
              role="status"
              class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200"
            >
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p class="font-semibold">{t('group.lifecycleBannerTitle')}</p>
                <p class="mt-0.5 leading-relaxed">
                  {lifecycleWarning.inactivity && lifecycleWarning.eventLimit
                    ? t('group.lifecycleBannerBoth')
                    : lifecycleWarning.inactivity
                      ? t('group.lifecycleBannerInactivity')
                      : t('group.lifecycleBannerEventLimit')}
                </p>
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
              <ExpenseFeed
                state={state}
                isLocalPending={group.status === 'local_pending'}
                visibleEntryCount={visibleEntryCount}
                onVisibleEntryCountChange={setVisibleEntryCount}
                onSelectExpense={(entry) =>
                  setExpenseSheet({ mode: 'edit', entry, generation: historyGeneration })
                }
                onSelectSettlement={(entry) =>
                  setSettlementSheet({ mode: 'edit', entry, generation: historyGeneration })
                }
                onShare={() => setShareOpen(true)}
              />
            </div>
          ) : (
            /* Tab 2: Balances */
            <div
              id={balancesPanelId}
              role="tabpanel"
              aria-labelledby={balancesTabId}
              class="space-y-6 text-start"
            >
              <BalancesPanel
                state={state}
                selfParticipantId={group.selfParticipantId}
                isExpired={isReadOnly}
                onSettle={(transfer) =>
                  setSettlementSheet({
                    mode: 'prefill',
                    prefill: transfer,
                    generation: historyGeneration,
                  })
                }
                onCreateSettlement={() =>
                  setSettlementSheet({ mode: 'create', generation: historyGeneration })
                }
              />
            </div>
          )}
        </div>
      </AppShell>

      <IdentityModal
        key={identitySession}
        open={showIdentityModal}
        groupName={displayName}
        participants={state.activeParticipants}
        readOnly={isReadOnly}
        historyGeneration={historyGeneration}
        staleEdit={staleEdit}
        onSelectParticipant={handleSelectSelfParticipant}
        onCreateAndSelectSelf={handleCreateAndSelectSelf}
        onBackToOverview={onBackToOverview}
      />

      <GroupSettingsSheet
        open={settingsGeneration !== null && !showIdentityModal}
        onClose={() => setSettingsGeneration(null)}
        group={group}
        state={state}
        onRenameGroup={handleRenameGroup}
        onAddParticipant={handleAddParticipant}
        onRenameParticipant={handleRenameParticipant}
        onDeleteParticipant={handleDeleteParticipant}
        onSetSelfParticipant={(participantId) => {
          if (settingsGeneration === null) throw new Error('Settings are not open.');
          return handleSelectSelfParticipant(participantId, settingsGeneration);
        }}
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
        isExpired={isReadOnly}
        entry={activeExpenseEntry}
        onSave={handleSaveExpense}
        onDelete={handleDeleteExpense}
      />

      <SettlementSheet
        open={settlementSheet.mode !== 'closed' && !showIdentityModal}
        onClose={() => setSettlementSheet({ mode: 'closed' })}
        state={state}
        selfParticipantId={group.selfParticipantId}
        isExpired={isReadOnly}
        entry={activeSettlementEntry}
        prefill={settlementSheet.mode === 'prefill' ? settlementSheet.prefill : null}
        onSave={handleSaveSettlement}
        onDelete={handleDeleteSettlement}
      />

      <UndoSnackbar
        open={undoToast !== null && !showIdentityModal && !isReadOnly}
        toastId={undoToast?.id ?? 0}
        message={
          undoToast?.entry.kind === 'settlement'
            ? t('undo.settlementDeleted')
            : t('undo.expenseDeleted')
        }
        undoLabel={t('undo.actionButton')}
        dismissAriaLabel={t('undo.dismissAriaLabel')}
        hasFab={activeTab === 'expenses' && !isReadOnly}
        onUndo={handleUndoDelete}
        onDismiss={() => setUndoToast(null)}
      />
    </>
  );
}
