import { useCallback, useEffect, useId, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import { SUPPORTED_LOCALES, useI18n } from '../i18n';
import { buildLinksExport, importLinksIntoStorage } from '../storage/linkTransfer';
import type { LinksImportExecutionResult } from '../storage/types';
import type { InstanceLegalLinks } from '../sync/engine';
import { BottomSheet } from './BottomSheet';
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowBackIcon,
  CheckIcon,
  ChevronForwardIcon,
  CopyIcon,
  DownloadIcon,
  UploadIcon,
} from './Icons';
import { fetchThirdPartyNotices } from './thirdPartyNotices';

const REPOSITORY_URL = 'https://github.com/thurse93/fsplit';

export interface AppSettingsSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Operator legal links from `/api/v1/meta`, mirrored in the About section when configured. */
  readonly legal: InstanceLegalLinks;
  /** Opens focused directly on the import section when triggered from the empty state. */
  readonly initialSection?: 'settings' | 'import';
  /** Notifies the host view after one or more groups were imported. */
  readonly onGroupsImported?: (importedGroupIds: readonly string[]) => void;
}

type ExportFeedback =
  | { readonly kind: 'copied' }
  | { readonly kind: 'downloaded' }
  | { readonly kind: 'copy_failed' }
  | null;

type ImportFeedback =
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }
  | null;

type SettingsView = 'main' | 'licenses';

type NoticesState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly text: string }
  | { readonly status: 'dev_unavailable' }
  | { readonly status: 'error' };

/**
 * App-level settings sheet providing interface language selection,
 * one-time device transfer (versioned fsplit-links export and import),
 * and an About section with an in-sheet drill-in for third-party license notices.
 */
export function AppSettingsSheet({
  open,
  onClose,
  legal,
  initialSection = 'settings',
  onGroupsImported,
}: AppSettingsSheetProps) {
  const { storage } = useAppServices();
  const { locale, setLocale, t } = useI18n();

  const importTextareaId = useId();
  const importErrorId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importTextareaRef = useRef<HTMLTextAreaElement>(null);
  const licensesButtonRef = useRef<HTMLButtonElement>(null);
  const licensesBackButtonRef = useRef<HTMLButtonElement>(null);
  const sheetBodyRef = useRef<HTMLDivElement>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const noticesRequestIdRef = useRef(0);

  const [view, setView] = useState<SettingsView>('main');
  const [notices, setNotices] = useState<NoticesState>({ status: 'idle' });
  const [groupCount, setGroupCount] = useState<number>(0);
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback>(null);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<ImportFeedback>(null);

  useEffect(() => {
    if (!open) {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      noticesRequestIdRef.current += 1;
      setView('main');
      return;
    }

    let cancelled = false;
    setView('main');
    setExportFeedback(null);
    setImportFeedback(null);
    setImportText('');
    setImporting(false);

    void storage.listGroups().then((groups) => {
      if (!cancelled) {
        setGroupCount(groups.length);
      }
    });

    if (initialSection === 'import') {
      window.requestAnimationFrame(() => {
        importTextareaRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }

    return () => {
      cancelled = true;
    };
  }, [open, initialSection, storage]);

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

  const handleOpenLicenses = () => {
    setView('licenses');
    window.requestAnimationFrame(() => {
      if (sheetBodyRef.current) {
        sheetBodyRef.current.scrollTop = 0;
      }
      licensesBackButtonRef.current?.focus();
    });

    if (notices.status !== 'loaded' && notices.status !== 'loading') {
      void loadNotices();
    }
  };

  const handleCloseLicenses = () => {
    setView('main');
    window.requestAnimationFrame(() => {
      licensesButtonRef.current?.focus();
    });
  };

  const scheduleClearExportFeedback = () => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setExportFeedback(null);
      feedbackTimerRef.current = null;
    }, 3000);
  };

  const buildExportJson = async (space: number = 2): Promise<string | null> => {
    const groups = await storage.listGroups();
    setGroupCount(groups.length);
    if (groups.length === 0) {
      return null;
    }
    const payload = buildLinksExport(groups, window.location.origin);
    return JSON.stringify(payload, null, space);
  };

  const handleDownloadExport = async () => {
    const json = await buildExportJson();
    if (!json) return;

    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const datePart = new Date().toISOString().slice(0, 10);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `fsplit-links-${datePart}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    setExportFeedback({ kind: 'downloaded' });
    scheduleClearExportFeedback();
  };

  const handleCopyExport = async () => {
    const json = await buildExportJson(0);
    if (!json) return;

    if (!navigator.clipboard?.writeText) {
      setExportFeedback({ kind: 'copy_failed' });
      return;
    }

    try {
      await navigator.clipboard.writeText(json);
      setExportFeedback({ kind: 'copied' });
      scheduleClearExportFeedback();
    } catch {
      setExportFeedback({ kind: 'copy_failed' });
    }
  };

  const formatImportError = (
    result: Extract<LinksImportExecutionResult, { ok: false }>,
  ): string => {
    switch (result.code) {
      case 'invalid_json':
        return t('settings.importErrorInvalidJson');
      case 'invalid_format':
        return t('settings.importErrorInvalidFormat');
      case 'unsupported_version':
        return t('settings.importErrorUnsupportedVersion');
      case 'invalid_origin':
        return t('settings.importErrorInvalidOrigin');
      case 'origin_mismatch':
        return t('settings.importErrorOriginMismatch', {
          importOrigin: result.importOrigin ?? '?',
          expectedOrigin: result.expectedOrigin ?? window.location.origin,
        });
      case 'invalid_groups':
        return t('settings.importErrorInvalidGroups');
    }
  };

  const formatImportSuccess = (importedCount: number, skippedCount: number): string => {
    if (importedCount === 0 && skippedCount === 0) {
      return t('settings.importSuccessNoneInFile');
    }
    if (importedCount === 0) {
      return skippedCount === 1
        ? t('settings.importSuccessAllExistingOne')
        : t('settings.importSuccessAllExistingMany', { count: skippedCount });
    }
    if (skippedCount === 0) {
      return importedCount === 1
        ? t('settings.importSuccessImportedOne')
        : t('settings.importSuccessImportedMany', { count: importedCount });
    }
    return importedCount === 1
      ? t('settings.importSuccessImportedAndSkippedOne', { skipped: skippedCount })
      : t('settings.importSuccessImportedAndSkippedMany', {
          imported: importedCount,
          skipped: skippedCount,
        });
  };

  const runImport = async (rawJson: string) => {
    if (importing) return;

    if (rawJson.trim().length === 0) {
      setImportFeedback({ kind: 'error', message: t('settings.importErrorEmpty') });
      importTextareaRef.current?.focus();
      return;
    }

    setImporting(true);
    setImportFeedback(null);

    try {
      const result = await importLinksIntoStorage(storage, rawJson, window.location.origin);
      if (!result.ok) {
        setImportFeedback({ kind: 'error', message: formatImportError(result) });
        return;
      }

      setImportText('');
      const updatedGroups = await storage.listGroups();
      setGroupCount(updatedGroups.length);
      setImportFeedback({
        kind: 'success',
        message: formatImportSuccess(result.importedCount, result.skippedCount),
      });

      if (result.importedGroupIds.length > 0) {
        onGroupsImported?.(result.importedGroupIds);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleFileChange = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      await runImport(text);
    } catch {
      setImportFeedback({ kind: 'error', message: t('settings.importErrorFileRead') });
    }
  };

  const isLicensesView = view === 'licenses';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      onEscape={isLicensesView ? handleCloseLicenses : onClose}
      title={isLicensesView ? t('settings.licensesTitle') : t('settings.title')}
      headerStart={
        isLicensesView ? (
          <button
            ref={licensesBackButtonRef}
            type="button"
            onClick={handleCloseLicenses}
            aria-label={t('common.back')}
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ArrowBackIcon />
          </button>
        ) : undefined
      }
      fullHeight={isLicensesView}
      bodyRef={sheetBodyRef}
      initialFocusRef={
        !isLicensesView && initialSection === 'import' ? importTextareaRef : undefined
      }
    >
      {isLicensesView ? (
        <div class="space-y-4 text-start">
          {notices.status === 'loading' || notices.status === 'idle' ? (
            <div class="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <div
                role="status"
                aria-label={t('settings.licensesLoading')}
                class="size-7 animate-spin rounded-full border-2 border-zinc-300 border-t-emerald-500 dark:border-zinc-700 dark:border-t-emerald-400"
              />
              <p class="text-xs text-zinc-600 dark:text-zinc-400">
                {t('settings.licensesLoading')}
              </p>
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
      ) : (
        <div class="space-y-6">
          {/* Section 1: Interface language */}
          <section aria-label={t('settings.languageSection')} class="space-y-3">
            <div class="text-start">
              <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('settings.languageSection')}
              </h3>
              <p class="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                {t('settings.languageHint')}
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label={t('settings.languageAriaGroup')}
              class="grid grid-cols-1 gap-2"
            >
              {SUPPORTED_LOCALES.map((option) => {
                const selected = option.code === locale;
                return (
                  <button
                    key={option.code}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setLocale(option.code)}
                    class={`flex min-h-11 w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-start text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                      selected
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-950 dark:border-emerald-500/70 dark:bg-emerald-950/40 dark:text-emerald-100'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-900 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <span>{option.nativeName}</span>
                    {selected ? (
                      <CheckIcon class="size-4 text-emerald-600 dark:text-emerald-400" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </section>

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          {/* Section 2: Device transfer (Link export & import) */}
          <section aria-label={t('settings.transferSection')} class="space-y-4 text-start">
            <div>
              <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t('settings.transferSection')}
              </h3>
              <p class="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                {t('settings.transferSubtitle')}
              </p>
            </div>

            <div class="flex items-start gap-2.5 rounded-xl border border-amber-300/80 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-200">
              <AlertTriangleIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <p>{t('settings.transferSecurityNotice')}</p>
            </div>

            {/* Export */}
            <div class="space-y-2.5">
              <h4 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                {t('settings.exportHeading')}
              </h4>

              {groupCount === 0 ? (
                <p class="rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/50 dark:text-zinc-400">
                  {t('settings.exportEmptyHint')}
                </p>
              ) : (
                <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadExport()}
                    class="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <DownloadIcon />
                    <span>{t('settings.exportDownloadButton')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyExport()}
                    class="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-100 dark:hover:bg-zinc-800"
                  >
                    {exportFeedback?.kind === 'copied' ? (
                      <CheckIcon class="size-4 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <CopyIcon />
                    )}
                    <span>
                      {exportFeedback?.kind === 'copied'
                        ? t('common.copied')
                        : t('settings.exportCopyButton')}
                    </span>
                  </button>
                </div>
              )}

              {exportFeedback?.kind === 'downloaded' ? (
                <p
                  role="status"
                  aria-live="polite"
                  class="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400"
                >
                  <CheckIcon class="size-3.5 shrink-0" />
                  <span>{t('settings.exportDownloaded')}</span>
                </p>
              ) : null}

              {exportFeedback?.kind === 'copied' ? (
                <p
                  role="status"
                  aria-live="polite"
                  class="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400"
                >
                  <CheckIcon class="size-3.5 shrink-0" />
                  <span>{t('settings.exportCopied')}</span>
                </p>
              ) : null}

              {exportFeedback?.kind === 'copy_failed' ? (
                <p
                  role="alert"
                  class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
                >
                  <AlertCircleIcon class="size-3.5 shrink-0" />
                  <span>{t('settings.exportCopyFailed')}</span>
                </p>
              ) : null}
            </div>

            {/* Import */}
            <div class="space-y-3 pt-1">
              <h4 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                {t('settings.importHeading')}
              </h4>

              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(event) => void handleFileChange(event.currentTarget)}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                  class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-50 px-3.5 py-2.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  <UploadIcon />
                  <span>{t('settings.importFileButton')}</span>
                </button>
              </div>

              <div class="space-y-1.5">
                <label
                  htmlFor={importTextareaId}
                  class="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  {t('settings.importTextareaLabel')}
                </label>
                <textarea
                  ref={importTextareaRef}
                  id={importTextareaId}
                  rows={4}
                  value={importText}
                  spellcheck={false}
                  placeholder={t('settings.importTextareaPlaceholder')}
                  aria-invalid={importFeedback?.kind === 'error' ? 'true' : undefined}
                  aria-describedby={importFeedback?.kind === 'error' ? importErrorId : undefined}
                  onInput={(event) => {
                    setImportText(event.currentTarget.value);
                    if (importFeedback?.kind === 'error') {
                      setImportFeedback(null);
                    }
                  }}
                  class={`w-full rounded-xl border bg-zinc-50 px-3 py-2.5 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                    importFeedback?.kind === 'error'
                      ? 'border-red-500 dark:border-red-500/80'
                      : 'border-zinc-300 dark:border-zinc-700'
                  }`}
                />
              </div>

              {importFeedback?.kind === 'error' ? (
                <div
                  id={importErrorId}
                  role="alert"
                  class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                >
                  <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
                  <span>{importFeedback.message}</span>
                </div>
              ) : null}

              {importFeedback?.kind === 'success' ? (
                <div
                  role="status"
                  aria-live="polite"
                  class="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
                >
                  <CheckIcon class="mt-0.5 size-4 shrink-0" />
                  <span>{importFeedback.message}</span>
                </div>
              ) : null}

              <button
                type="button"
                disabled={importing}
                onClick={() => void runImport(importText)}
                class="min-h-11 w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                {importing ? t('settings.importImportingButton') : t('settings.importSubmitButton')}
              </button>
            </div>
          </section>

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          {/* Section 3: About fsplit */}
          <section aria-label={t('settings.aboutSection')} class="space-y-3 text-start">
            <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {t('settings.aboutSection')}
            </h3>

            <div class="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-950/50">
              <div class="min-w-0">
                <div class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {t('app.name')}
                </div>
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
        </div>
      )}
    </BottomSheet>
  );
}
