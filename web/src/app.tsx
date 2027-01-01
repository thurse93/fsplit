import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { AppShell } from './components/AppShell';
import { AlertCircleIcon } from './components/Icons';
import { AppProvider, useAppServices } from './context/appContext';
import { useInstanceMeta } from './hooks/useInstanceMeta';
import { useI18n } from './i18n';
import { useHashRoute } from './router/hashRouter';
import { GroupScreen } from './screens/GroupScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LinkStatusScreen, type LinkStatusVariant } from './screens/LinkStatusScreen';
import { StorageError } from './storage';
import type { HistoryBuildProgress, InstanceLimits, LoadedGroup } from './sync/engine';

type GroupOpenState =
  | { readonly status: 'loading'; readonly progress?: HistoryBuildProgress }
  | {
      readonly status: 'ready';
      readonly loaded: LoadedGroup;
      readonly initialSyncNeeded: boolean;
    }
  | { readonly status: 'error'; readonly variant: LinkStatusVariant };

interface GroupRouteViewProps {
  readonly secret: string;
  readonly banner?: ComponentChildren;
  readonly limits: InstanceLimits;
  readonly onBackToOverview: () => void;
}

function GroupRouteView({ secret, banner, limits, onBackToOverview }: GroupRouteViewProps) {
  const { engine } = useAppServices();
  const [attempt, setAttempt] = useState(0);
  const [openState, setOpenState] = useState<GroupOpenState>({ status: 'loading' });

  const handleRetry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setOpenState({ status: 'loading' });

    async function openGroup() {
      try {
        const result = await engine.openGroupFromSecret(secret, (progress) => {
          if (!cancelled) {
            setOpenState((current) =>
              current.status === 'loading' ? { status: 'loading', progress } : current,
            );
          }
        });
        if (cancelled) return;

        switch (result.status) {
          case 'existing': {
            const loaded = await engine.loadGroupState(result.group.groupId);
            if (cancelled) return;
            if (!loaded) {
              setOpenState({ status: 'error', variant: { kind: 'not_found' } });
              return;
            }
            if (result.group.lastSyncedSeq > 0 && !loaded.state.initialized) {
              setOpenState({ status: 'error', variant: { kind: 'corrupted' } });
              return;
            }
            setOpenState({
              status: 'ready',
              loaded: {
                ...loaded,
                skippedCorruptCount: Math.max(
                  loaded.skippedCorruptCount,
                  result.skippedCorruptCount ?? 0,
                ),
              },
              initialSyncNeeded: result.group.status !== 'expired',
            });
            break;
          }
          case 'opened':
            setOpenState({
              status: 'ready',
              loaded: {
                group: result.group,
                state: result.state,
                pendingCount: 0,
                skippedCorruptCount: result.skippedCorruptCount,
              },
              initialSyncNeeded: false,
            });
            break;
          case 'not_found':
            setOpenState({ status: 'error', variant: { kind: 'not_found' } });
            break;
          case 'offline_or_error':
            setOpenState({
              status: 'error',
              variant: { kind: result.error.isNotFound ? 'not_found' : 'offline_or_error' },
            });
            break;
          case 'corrupted':
            setOpenState({ status: 'error', variant: { kind: 'corrupted' } });
            break;
        }
      } catch (error) {
        if (!cancelled) {
          setOpenState({
            status: 'error',
            variant: {
              kind:
                error instanceof StorageError && error.code === 'staging_unsupported'
                  ? 'unsupported_browser'
                  : 'corrupted',
            },
          });
        }
      }
    }

    void openGroup();

    return () => {
      cancelled = true;
    };
  }, [engine, secret, attempt]);

  if (openState.status === 'loading') {
    return (
      <LinkStatusScreen
        status={{ kind: 'loading' }}
        progress={openState.progress}
        onBackToOverview={onBackToOverview}
      />
    );
  }

  if (openState.status === 'error') {
    return (
      <LinkStatusScreen
        status={openState.variant}
        onRetry={handleRetry}
        onBackToOverview={onBackToOverview}
      />
    );
  }

  return (
    <GroupScreen
      key={openState.loaded.group.groupId}
      groupId={openState.loaded.group.groupId}
      initialLoaded={openState.loaded}
      initialSyncNeeded={openState.initialSyncNeeded}
      banner={banner}
      limits={limits}
      onBackToOverview={onBackToOverview}
    />
  );
}

function BootLoadingScreen() {
  const { t } = useI18n();
  return (
    <AppShell headerTitle={<h1>{t('app.name')}</h1>}>
      <div class="flex items-center justify-center py-16">
        <div
          role="status"
          aria-label={t('app.loading')}
          class="size-8 animate-spin rounded-full border-2 border-zinc-300 border-t-emerald-500 dark:border-zinc-700 dark:border-t-emerald-400"
        />
      </div>
    </AppShell>
  );
}

function BootErrorScreen() {
  const { t } = useI18n();
  return (
    <AppShell headerTitle={<h1>{t('app.name')}</h1>}>
      <div
        role="alert"
        class="mx-auto mt-8 flex max-w-sm flex-col items-center rounded-2xl border border-red-200 bg-red-50 p-6 text-center dark:border-red-900/60 dark:bg-red-950/30"
      >
        <div class="mb-3 text-red-600 dark:text-red-400">
          <AlertCircleIcon />
        </div>
        <h2 class="text-base font-semibold text-zinc-900 dark:text-zinc-50">
          {t('app.storageErrorTitle')}
        </h2>
        <p class="mt-2 text-sm text-zinc-700 dark:text-zinc-300">{t('app.storageErrorBody')}</p>
      </div>
    </AppShell>
  );
}

function RoutedApp() {
  const { route, goHome, goToGroup } = useHashRoute();
  const { announcement, popularCurrencies, legal, limits, dismissAnnouncement } = useInstanceMeta();

  const announcementBanner = announcement ? (
    <AnnouncementBanner announcement={announcement} onDismiss={dismissAnnouncement} />
  ) : undefined;

  switch (route.view) {
    case 'home':
      return (
        <HomeScreen
          banner={announcementBanner}
          popularCurrencyCodes={popularCurrencies}
          legal={legal}
          limits={limits}
          onOpenGroup={goToGroup}
        />
      );
    case 'group':
      return (
        <GroupRouteView
          secret={route.secret}
          banner={announcementBanner}
          limits={limits}
          onBackToOverview={goHome}
        />
      );
    case 'link_error':
      return (
        <LinkStatusScreen
          status={
            route.reason === 'unsupported_version'
              ? { kind: 'unsupported_version', version: route.version }
              : { kind: 'invalid' }
          }
          onBackToOverview={goHome}
        />
      );
  }
}

export function App() {
  return (
    <AppProvider>
      {(bootstrap) => {
        if (bootstrap.status === 'loading') {
          return <BootLoadingScreen />;
        }
        if (bootstrap.status === 'error') {
          return <BootErrorScreen />;
        }
        return <RoutedApp />;
      }}
    </AppProvider>
  );
}
