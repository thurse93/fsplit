import { AppShell } from '../components/AppShell';
import { AlertCircleIcon, ArrowBackIcon, WifiOffIcon } from '../components/Icons';
import { useI18n } from '../i18n';
import type { HistoryBuildProgress } from '../sync/engine';

export type LinkStatusVariant =
  | { readonly kind: 'loading' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'offline_or_error' }
  | { readonly kind: 'corrupted' }
  | { readonly kind: 'unsupported_browser' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unsupported_version'; readonly version: number };

export interface LinkStatusScreenProps {
  readonly status: LinkStatusVariant;
  readonly progress?: HistoryBuildProgress;
  readonly onRetry?: () => void;
  readonly onBackToOverview: () => void;
}

/**
 * Dedicated screen for initial group link loading and error edge cases
 * (not_found, offline on first open, invalid/unsupported link, decryption failure).
 */
export function LinkStatusScreen({
  status,
  progress,
  onRetry,
  onBackToOverview,
}: LinkStatusScreenProps) {
  const { t } = useI18n();

  const isLoading = status.kind === 'loading';
  const showRetry =
    (status.kind === 'not_found' ||
      status.kind === 'offline_or_error' ||
      status.kind === 'corrupted') &&
    onRetry !== undefined;

  let title: string;
  let body: string;

  switch (status.kind) {
    case 'loading':
      title = t('linkStatus.loadingTitle');
      body = t('linkStatus.loadingBody');
      break;
    case 'not_found':
      title = t('linkStatus.notFoundTitle');
      body = t('linkStatus.notFoundBody');
      break;
    case 'offline_or_error':
      title = t('linkStatus.offlineTitle');
      body = t('linkStatus.offlineBody');
      break;
    case 'corrupted':
      title = t('linkStatus.corruptedTitle');
      body = t('linkStatus.corruptedBody');
      break;
    case 'unsupported_browser':
      title = t('linkStatus.unsupportedBrowserTitle');
      body = t('linkStatus.unsupportedBrowserBody');
      break;
    case 'invalid':
      title = t('linkStatus.invalidTitle');
      body = t('linkStatus.invalidBody');
      break;
    case 'unsupported_version':
      title = t('linkStatus.unsupportedVersionTitle');
      body = t('linkStatus.unsupportedVersionBody', { version: status.version });
      break;
  }

  return (
    <AppShell
      headerStart={
        <button
          type="button"
          onClick={onBackToOverview}
          aria-label={t('common.backToOverview')}
          class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <ArrowBackIcon />
        </button>
      }
      headerTitle={<span>{t('app.name')}</span>}
    >
      <div class="mx-auto mt-8 flex max-w-sm flex-col items-center rounded-2xl border border-zinc-200 bg-zinc-50 p-6 text-center dark:border-zinc-800 dark:bg-zinc-950/60">
        {isLoading ? (
          <div
            role="status"
            aria-label={title}
            class="mb-4 size-10 animate-spin rounded-full border-2 border-zinc-300 border-t-emerald-500 dark:border-zinc-700 dark:border-t-emerald-400"
          />
        ) : (
          <div class="mb-4 flex size-12 items-center justify-center rounded-full bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            {status.kind === 'offline_or_error' ? <WifiOffIcon /> : <AlertCircleIcon />}
          </div>
        )}

        <h1 class="text-lg font-semibold text-zinc-900 dark:text-zinc-50">{title}</h1>
        <p class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{body}</p>
        {isLoading && progress ? (
          <p role="status" aria-live="polite" class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            {progress.totalEvents !== undefined
              ? t('linkStatus.loadingProgress', {
                  processed: progress.processedEvents,
                  total: progress.totalEvents,
                })
              : t('linkStatus.loadingProgressUnknown', { processed: progress.processedEvents })}
          </p>
        ) : null}

        {status.kind === 'not_found' ? (
          <ul class="mt-4 w-full list-disc space-y-1.5 ps-5 text-start text-sm text-zinc-600 dark:text-zinc-400">
            <li>{t('linkStatus.notFoundReasonInvalid')}</li>
            <li>{t('linkStatus.notFoundReasonExpired')}</li>
            <li>{t('linkStatus.notFoundReasonOfflineCreator')}</li>
          </ul>
        ) : null}

        {!isLoading ? (
          <div class="mt-6 flex w-full flex-col gap-2.5">
            {showRetry ? (
              <button
                type="button"
                onClick={onRetry}
                class="min-h-11 w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {t('common.retry')}
              </button>
            ) : null}

            <button
              type="button"
              onClick={onBackToOverview}
              class="min-h-11 w-full rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              {t('common.backToOverview')}
            </button>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
