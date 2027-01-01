import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { AppSettingsSheet } from '../components/AppSettingsSheet';
import { AppShell } from '../components/AppShell';
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ChevronForwardIcon,
  ClockIcon,
  LinkIcon,
  PlusIcon,
  SettingsIcon,
  UploadIcon,
} from '../components/Icons';
import { NewGroupSheet } from '../components/NewGroupSheet';
import { OpenGroupLinkSheet } from '../components/OpenGroupLinkSheet';
import { useAppServices } from '../context/appContext';
import { useI18n } from '../i18n';
import type { GroupSummary } from '../storage/types';
import type { CreatedLocalGroup, InstanceLegalLinks, InstanceLimits } from '../sync/engine';
import { resolveHomeGroupStatus } from './homeGroupStatus';
import { resolveLifecycleWarning } from './lifecycleWarnings';

export interface HomeScreenProps {
  readonly banner?: ComponentChildren;
  readonly popularCurrencyCodes?: readonly string[];
  readonly legal: InstanceLegalLinks;
  readonly limits: InstanceLimits;
  readonly onOpenGroup: (secret: string) => void;
}

/**
 * Overview screen ("Your groups") listing locally stored groups sorted by lastOpenedAt
 * descending, with offline-capable group creation, direct link opening, and device transfer access.
 */
export function HomeScreen({
  banner,
  popularCurrencyCodes,
  legal,
  limits,
  onOpenGroup,
}: HomeScreenProps) {
  const { storage, engine } = useAppServices();
  const { t } = useI18n();

  const [groups, setGroups] = useState<readonly GroupSummary[] | null>(null);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [openLinkOpen, setOpenLinkOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<'settings' | 'import'>(
    'settings',
  );

  const loadGroups = useCallback(async () => {
    const summaries = await storage.listGroupSummaries();
    setGroups(summaries);
    return summaries;
  }, [storage]);

  const syncStoredGroups = useCallback(
    async (groupIds: readonly string[]) => {
      if (groupIds.length === 0) return;
      await Promise.allSettled(groupIds.map((groupId) => engine.syncGroup(groupId)));
      await loadGroups();
    },
    [engine, loadGroups],
  );

  useEffect(() => {
    let cancelled = false;

    async function refreshAndSync() {
      const summaries = await storage.listGroupSummaries();
      if (cancelled) return;
      setGroups(summaries);

      const syncableIds = summaries
        .filter((group) => group.status !== 'expired')
        .map((group) => group.groupId);
      if (syncableIds.length === 0) return;

      await Promise.allSettled(syncableIds.map((groupId) => engine.syncGroup(groupId)));
      if (!cancelled) {
        const refreshed = await storage.listGroupSummaries();
        if (!cancelled) {
          setGroups(refreshed);
        }
      }
    }

    void refreshAndSync();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshAndSync();
      }
    };

    const handleOnline = () => {
      void refreshAndSync();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [storage, engine]);

  const openSettings = (section: 'settings' | 'import') => {
    setSettingsInitialSection(section);
    setSettingsOpen(true);
  };

  const handleGroupCreated = (created: CreatedLocalGroup) => {
    setNewGroupOpen(false);
    onOpenGroup(created.group.secret);
  };

  const handleOpenGroupFromLink = (secret: string) => {
    setOpenLinkOpen(false);
    onOpenGroup(secret);
  };

  const handleGroupsImported = (importedGroupIds: readonly string[]) => {
    void loadGroups();
    void syncStoredGroups(importedGroupIds);
  };

  const hasGroups = groups !== null && groups.length > 0;

  const hasLegalLinks = Boolean(legal.privacyUrl || legal.legalUrl);

  const legalFooter = hasLegalLinks ? (
    <nav
      aria-label={t('legal.footerAriaLabel')}
      class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-zinc-200/80 pt-2 text-xs leading-tight text-zinc-500 dark:border-zinc-800 dark:text-zinc-400"
    >
      {legal.privacyUrl ? (
        <a
          href={legal.privacyUrl}
          referrerPolicy="no-referrer"
          class="inline-flex min-h-3 items-center rounded px-1 py-0.5 transition-colors hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:text-zinc-100"
        >
          {t('legal.privacy')}
        </a>
      ) : null}
      {legal.legalUrl ? (
        <a
          href={legal.legalUrl}
          referrerPolicy="no-referrer"
          class="inline-flex min-h-3 items-center rounded px-1 py-0.5 transition-colors hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:text-zinc-100"
        >
          {t('legal.legal')}
        </a>
      ) : null}
    </nav>
  ) : undefined;

  return (
    <>
      <AppShell
        banner={banner}
        headerTitle={<h1>{t('app.name')}</h1>}
        headerEnd={
          <button
            type="button"
            onClick={() => openSettings('settings')}
            aria-label={t('home.settingsAriaLabel')}
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <SettingsIcon />
          </button>
        }
        fab={
          hasGroups ? (
            <button
              type="button"
              onClick={() => setNewGroupOpen(true)}
              class="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-emerald-950/20 transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:shadow-black/40 dark:hover:bg-emerald-400"
            >
              <PlusIcon class="size-5" />
              <span>{t('home.newGroupFab')}</span>
            </button>
          ) : undefined
        }
        footer={legalFooter}
      >
        {groups === null ? null : groups.length === 0 ? (
          <section class="mx-auto mt-8 flex max-w-sm flex-col items-center rounded-2xl border border-zinc-200 bg-zinc-50 p-6 text-center dark:border-zinc-800 dark:bg-zinc-950/60">
            <h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
              {t('home.emptyTitle')}
            </h2>
            <p class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('home.emptyBody')}</p>

            <div class="mt-6 flex w-full flex-col gap-2.5">
              <button
                type="button"
                onClick={() => setNewGroupOpen(true)}
                class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                <PlusIcon class="size-4" />
                <span>{t('home.emptyCreateButton')}</span>
              </button>

              <button
                type="button"
                onClick={() => setOpenLinkOpen(true)}
                class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
              >
                <LinkIcon class="size-4 shrink-0" />
                <span>{t('home.openLinkButton')}</span>
              </button>

              <button
                type="button"
                onClick={() => openSettings('import')}
                class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-200/60 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100"
              >
                <UploadIcon class="size-4 shrink-0" />
                <span>{t('home.emptyImportButton')}</span>
              </button>
            </div>
          </section>
        ) : (
          <section aria-label={t('home.groupsHeading')} class="space-y-3">
            <h2 class="px-1 text-start text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
              {t('home.groupsHeading')}
            </h2>

            <ul class="space-y-2">
              {groups.map((group) => {
                const status = resolveHomeGroupStatus(group);
                const statusLabel =
                  status === null
                    ? null
                    : status.kind === 'expired'
                      ? t('home.statusExpired')
                      : status.kind === 'event_limit'
                        ? status.count > 0
                          ? t('home.statusEventLimitPending', { count: status.count })
                          : t('home.statusEventLimit')
                        : status.kind === 'batch_blocked'
                          ? t('home.statusBatchBlocked', { count: status.count })
                          : status.kind === 'rebuilding'
                            ? t('home.statusRebuilding')
                            : status.kind === 'local_only'
                              ? t('home.statusLocalOnly')
                              : status.kind === 'local_pending_count'
                                ? t('home.statusLocalPendingCount', { count: status.count })
                                : t('home.statusPendingCount', { count: status.count });

                return (
                  <li key={group.groupId}>
                    <button
                      type="button"
                      onClick={() => onOpenGroup(group.secret)}
                      class="flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/80 px-4 py-3 text-start transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-800/40 dark:hover:bg-zinc-800/80"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {group.cachedName || t('home.unnamedGroup')}
                        </div>

                        {status && statusLabel ? (
                          <div
                            class={`mt-0.5 flex items-center gap-1.5 text-xs ${
                              status.kind === 'expired' || status.kind === 'event_limit'
                                ? 'text-zinc-500 dark:text-zinc-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {status.kind === 'expired' || status.kind === 'event_limit' ? (
                              <AlertCircleIcon class="size-3.5 shrink-0" />
                            ) : (
                              <ClockIcon class="size-3.5 shrink-0" />
                            )}
                            <span class="truncate tabular-nums">{statusLabel}</span>
                          </div>
                        ) : null}
                        {(status?.kind === 'event_limit' && status.count > 0) ||
                        status?.kind === 'batch_blocked' ? (
                          <p class="mt-0.5 text-xs text-amber-700 dark:text-amber-300">
                            {t('home.eventLimitPendingNotice')}
                          </p>
                        ) : null}
                      </div>

                      <div class="flex shrink-0 items-center gap-2">
                        {resolveLifecycleWarning(group, limits, Date.now()) ? (
                          <span
                            role="img"
                            aria-label={t('home.lifecycleWarningLabel')}
                            title={t('home.lifecycleWarningLabel')}
                            class="text-amber-700 dark:text-amber-400"
                          >
                            <AlertTriangleIcon class="size-4" />
                          </span>
                        ) : null}
                        {group.cachedCurrency ? (
                          <span class="rounded-lg bg-zinc-200/80 px-2 py-1 text-xs font-medium text-zinc-700 tabular-nums dark:bg-zinc-800 dark:text-zinc-300">
                            {group.cachedCurrency}
                          </span>
                        ) : null}
                        <ChevronForwardIcon class="size-4 text-zinc-400 dark:text-zinc-500" />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div class="pt-1">
              <button
                type="button"
                onClick={() => setOpenLinkOpen(true)}
                class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100"
              >
                <LinkIcon class="size-4 shrink-0" />
                <span>{t('home.openLinkButton')}</span>
              </button>
            </div>
          </section>
        )}
      </AppShell>

      <NewGroupSheet
        open={newGroupOpen}
        onClose={() => setNewGroupOpen(false)}
        onCreated={handleGroupCreated}
        popularCurrencyCodes={popularCurrencyCodes}
      />

      <OpenGroupLinkSheet
        open={openLinkOpen}
        onClose={() => setOpenLinkOpen(false)}
        onOpenGroup={handleOpenGroupFromLink}
      />

      <AppSettingsSheet
        open={settingsOpen}
        initialSection={settingsInitialSection}
        legal={legal}
        onClose={() => setSettingsOpen(false)}
        onGroupsImported={handleGroupsImported}
      />
    </>
  );
}
