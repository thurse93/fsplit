import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { useI18n } from '../i18n';
import type { InstanceLegalLinks } from '../sync/engine';
import { AlertCircleIcon, ChevronForwardIcon } from './Icons';
import { fetchThirdPartyNotices } from './thirdPartyNotices';

const REPOSITORY_URL = 'https://github.com/thurse93/fsplit';

type NoticesState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly text: string }
  | { readonly status: 'dev_unavailable' }
  | { readonly status: 'error' };

export interface AppSettingsAboutSectionProps {
  readonly open: boolean;
  readonly legal: InstanceLegalLinks;
  readonly licensesView: boolean;
  readonly onOpenLicenses: () => void;
  readonly licensesButtonRef: { current: HTMLButtonElement | null };
  readonly licensesBackButtonRef: { current: HTMLButtonElement | null };
  readonly bodyRef: { current: HTMLDivElement | null };
}

export function AppSettingsAboutSection({
  open,
  legal,
  licensesView,
  onOpenLicenses,
  licensesButtonRef,
  licensesBackButtonRef,
  bodyRef,
}: AppSettingsAboutSectionProps) {
  const { t } = useI18n();
  const noticesRequestIdRef = useRef(0);
  const [notices, setNotices] = useState<NoticesState>({ status: 'idle' });

  useEffect(() => {
    if (!open) {
      noticesRequestIdRef.current += 1;
      setNotices({ status: 'idle' });
    }
  }, [open]);

  const loadNotices = useCallback(async () => {
    const requestId = ++noticesRequestIdRef.current;
    setNotices({ status: 'loading' });

    const result = await fetchThirdPartyNotices();
    if (noticesRequestIdRef.current !== requestId) {
      return;
    }

    if (result.ok) {
      setNotices({ status: 'loaded', text: result.text });
    } else if (result.reason === 'dev_unavailable') {
      setNotices({ status: 'dev_unavailable' });
    } else {
      setNotices({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    if (open && licensesView && notices.status === 'idle') {
      void loadNotices();
    }
  }, [open, licensesView, notices.status, loadNotices]);

  const handleOpenLicenses = () => {
    onOpenLicenses();
    window.requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }
      licensesBackButtonRef.current?.focus();
    });
  };

  if (licensesView) {
    return (
      <div class="space-y-4 text-start">
        {notices.status === 'loading' || notices.status === 'idle' ? (
          <div class="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <div
              role="status"
              aria-label={t('settings.licensesLoading')}
              class="size-7 animate-spin rounded-full border-2 border-zinc-300 border-t-emerald-500 dark:border-zinc-700 dark:border-t-emerald-400"
            />
            <p class="text-xs text-zinc-600 dark:text-zinc-400">{t('settings.licensesLoading')}</p>
          </div>
        ) : notices.status === 'dev_unavailable' ? (
          <div class="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3.5 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
            {t('settings.licensesDevUnavailable')}
          </div>
        ) : notices.status === 'error' ? (
          <div class="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
            <div role="alert" class="flex items-start gap-2">
              <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
              <span>{t('settings.licensesLoadError')}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadNotices()}
              class="inline-flex min-h-11 items-center justify-center rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-900 transition-colors hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-red-800 dark:bg-zinc-900 dark:text-red-100 dark:hover:bg-red-950"
            >
              {t('common.retry')}
            </button>
          </div>
        ) : (
          <pre
            dir="ltr"
            class="overflow-x-auto rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-200"
          >
            {notices.text}
          </pre>
        )}
      </div>
    );
  }

  return (
    <section aria-label={t('settings.aboutSection')} class="space-y-3 text-start">
      <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        {t('settings.aboutSection')}
      </h3>
      <div class="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-950/50">
        <div class="min-w-0">
          <div class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{t('app.name')}</div>
          <div class="text-xs text-zinc-600 tabular-nums dark:text-zinc-400">
            {t('settings.aboutVersionLabel', { version: __APP_VERSION__ })}
          </div>
        </div>
        <span class="shrink-0 rounded-lg bg-zinc-200/80 px-2 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {t('settings.aboutLicenseBadge')}
        </span>
      </div>

      <div class="space-y-2">
        <a
          href={REPOSITORY_URL}
          referrerPolicy="no-referrer"
          class="flex min-h-11 w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-start text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800"
        >
          <span>{t('settings.aboutSourceCode')}</span>
          <ChevronForwardIcon class="size-4 text-zinc-400 dark:text-zinc-500" />
        </a>
        {legal.privacyUrl ? (
          <a
            href={legal.privacyUrl}
            referrerPolicy="no-referrer"
            class="flex min-h-11 w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-start text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <span>{t('legal.privacy')}</span>
            <ChevronForwardIcon class="size-4 text-zinc-400 dark:text-zinc-500" />
          </a>
        ) : null}
        {legal.imprintUrl ? (
          <a
            href={legal.imprintUrl}
            referrerPolicy="no-referrer"
            class="flex min-h-11 w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-start text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <span>{t('legal.imprint')}</span>
            <ChevronForwardIcon class="size-4 text-zinc-400 dark:text-zinc-500" />
          </a>
        ) : null}
        <button
          ref={licensesButtonRef}
          type="button"
          onClick={handleOpenLicenses}
          class="flex min-h-11 w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-start text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800"
        >
          <span>{t('settings.aboutLicensesButton')}</span>
          <ChevronForwardIcon class="size-4 text-zinc-400 dark:text-zinc-500" />
        </button>
      </div>
    </section>
  );
}
