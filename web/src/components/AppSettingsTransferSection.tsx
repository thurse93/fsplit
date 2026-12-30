import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import { useI18n } from '../i18n';
import { buildLinksExport, importLinksIntoStorage } from '../storage/linkTransfer';
import type { LinksImportExecutionResult } from '../storage/types';
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  UploadIcon,
} from './Icons';

type ExportFeedback =
  | { readonly kind: 'copied' }
  | { readonly kind: 'downloaded' }
  | { readonly kind: 'copy_failed' }
  | { readonly kind: 'storage_failed' }
  | null;

type ImportFeedback =
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }
  | null;

export interface AppSettingsTransferSectionProps {
  readonly open: boolean;
  readonly initialSection?: 'settings' | 'import';
  readonly importTextareaRef: { current: HTMLTextAreaElement | null };
  readonly onGroupsImported?: (importedGroupIds: readonly string[]) => void;
}

export function AppSettingsTransferSection({
  open,
  initialSection = 'settings',
  importTextareaRef,
  onGroupsImported,
}: AppSettingsTransferSectionProps) {
  const { storage } = useAppServices();
  const { t } = useI18n();

  const importTextareaId = useId();
  const importErrorId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const feedbackTimerRef = useRef<number | null>(null);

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
      setExportFeedback(null);
      setImportFeedback(null);
      setImportText('');
      setImporting(false);
      return;
    }

    let cancelled = false;
    setExportFeedback(null);
    setImportFeedback(null);
    setImportText('');
    setImporting(false);

    void storage
      .listGroups()
      .then((groups) => {
        if (!cancelled) {
          setGroupCount(groups.length);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExportFeedback({ kind: 'storage_failed' });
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
    try {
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
    } catch {
      setExportFeedback({ kind: 'storage_failed' });
    }
  };

  const handleCopyExport = async () => {
    let json: string | null;
    try {
      json = await buildExportJson(0);
    } catch {
      setExportFeedback({ kind: 'storage_failed' });
      return;
    }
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
      case 'storage_error':
        return t('settings.importErrorStorage');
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
      try {
        const updatedGroups = await storage.listGroups();
        setGroupCount(updatedGroups.length);
      } catch {
        setImportFeedback({ kind: 'error', message: t('settings.importErrorStorage') });
        return;
      }
      setImportFeedback({
        kind: 'success',
        message: formatImportSuccess(result.importedCount, result.skippedCount),
      });

      if (result.importedGroupIds.length > 0) {
        onGroupsImported?.(result.importedGroupIds);
      }
    } catch {
      setImportFeedback({ kind: 'error', message: t('settings.importErrorStorage') });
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

  return (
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
          <p role="alert" class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
            <AlertCircleIcon class="size-3.5 shrink-0" />
            <span>{t('settings.exportCopyFailed')}</span>
          </p>
        ) : null}
        {exportFeedback?.kind === 'storage_failed' ? (
          <p role="alert" class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
            <AlertCircleIcon class="size-3.5 shrink-0" />
            <span>{t('settings.exportStorageError')}</span>
          </p>
        ) : null}
      </div>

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
  );
}
