import { useCallback, useEffect, useState } from 'preact/hooks';
import { AppSettingsSheet } from './components/AppSettingsSheet';
import { AppShell } from './components/AppShell';
import { AlertCircleIcon, ArrowBackIcon, SettingsIcon } from './components/Icons';
import { AppProvider, useAppServices } from './context/appContext';
import { useI18n } from './i18n';
import { useHashRoute } from './router/hashRouter';
import { LinkStatusScreen, type LinkStatusVariant } from './screens/LinkStatusScreen';
import type { GroupRecord } from './storage';

function HomeShellPlaceholder() {
  const { t } = useI18n();
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <>
      <AppShell
        headerTitle={<h1>{t('app.name')}</h1>}
        headerEnd={
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t('home.settingsAriaLabel')}
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <SettingsIcon />
          </button>
        }
      >
        <section class="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-start dark:border-zinc-800 dark:bg-zinc-950/60">
          <h2 class="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {t('home.placeholderTitle')}
          </h2>
          <p class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('home.placeholderBody')}</p>
        </section>
      </AppShell>

      <AppSettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  );
}

type GroupOpenState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly group: GroupRecord }
  | { readonly status: 'error'; readonly variant: LinkStatusVariant };

interface GroupRouteViewProps {
  readonly secret: string;
  readonly onBackToOverview: () => void;
}

function GroupRouteView({ secret, onBackToOverview }: GroupRouteViewProps) {
  const { engine } = useAppServices();
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [openState, setOpenState] = useState<GroupOpenState>({ status: 'loading' });

  const handleRetry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setOpenState({ status: 'loading' });

    async function openGroup() {
      const result = await engine.openGroupFromSecret(secret);
      if (cancelled) return;

      switch (result.status) {
        case 'existing':
        case 'opened':
          setOpenState({ status: 'ready', group: result.group });
          break;
        case 'not_found':
          setOpenState({ status: 'error', variant: { kind: 'not_found' } });
          break;
        case 'offline_or_error':
          setOpenState({ status: 'error', variant: { kind: 'offline_or_error' } });
          break;
        case 'corrupted':
          setOpenState({ status: 'error', variant: { kind: 'corrupted' } });
          break;
      }
    }

    void openGroup();

    return () => {
      cancelled = true;
    };
  }, [engine, secret, attempt]);

  if (openState.status === 'loading') {
    return <LinkStatusScreen status={{ kind: 'loading' }} onBackToOverview={onBackToOverview} />;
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

  const { group } = openState;
  const statusText =
    group.status === 'local_pending'
      ? t('group.statusLocalPending')
      : group.status === 'expired'
        ? t('group.statusExpired')
        : t('group.statusActive');

  return (
    <AppShell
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
      headerTitle={<h1>{group.cachedName || t('app.name')}</h1>}
      headerSubtitle={<span>{statusText}</span>}
    >
      <section class="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-start dark:border-zinc-800 dark:bg-zinc-950/60">
        <p class="text-sm text-zinc-600 dark:text-zinc-400">{t('group.placeholderBody')}</p>
      </section>
    </AppShell>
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
  const { route, goHome } = useHashRoute();

  switch (route.view) {
    case 'home':
      return <HomeShellPlaceholder />;
    case 'group':
      return <GroupRouteView secret={route.secret} onBackToOverview={goHome} />;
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
