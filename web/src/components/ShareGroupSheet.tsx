import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { buildGroupUrl } from '../crypto';
import { useI18n } from '../i18n';
import type { GroupRecord } from '../storage/types';
import type { SyncOutcome } from '../sync/engine';
import { BottomSheet } from './BottomSheet';
import { AlertTriangleIcon, CheckIcon, CopyIcon, InfoIcon, RefreshIcon, ShareIcon } from './Icons';
import { buildQrCodeSvg } from './qrCodeSvg';
import {
  isShareAbortError,
  resolveShareGroupNotice,
  shouldShowShareQrCode,
} from './shareGroupViewModel';

export interface ShareGroupSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly group: GroupRecord;
  readonly groupName: string;
  readonly pendingCount: number;
  readonly syncing: boolean;
  readonly lastSyncOutcome: SyncOutcome | null;
  readonly onSyncNow: () => Promise<void>;
}

const COPIED_FEEDBACK_MS = 2500;

/**
 * Bottom sheet for sharing a group link via clipboard, native Web Share, or QR code,
 * with explicit status transparency for local-only, pending-outbox, and expired groups.
 */
export function ShareGroupSheet({
  open,
  onClose,
  group,
  groupName,
  pendingCount,
  syncing,
  lastSyncOutcome,
  onSyncNow,
}: ShareGroupSheetProps) {
  const { t } = useI18n();
  const linkFieldId = useId();
  const linkInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const wasLocalPendingRef = useRef(false);

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [syncAttempted, setSyncAttempted] = useState(false);
  const [syncedFromLocalPending, setSyncedFromLocalPending] = useState(false);

  const canSystemShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const shareUrl = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return buildGroupUrl(origin, group.secret);
  }, [group.secret]);

  const showQrCode = shouldShowShareQrCode(group.status);
  const qrSvg = useMemo(
    () => (open && showQrCode ? buildQrCodeSvg(shareUrl) : null),
    [open, showQrCode, shareUrl],
  );

  const notice = resolveShareGroupNotice(group.status, pendingCount);

  useEffect(() => {
    if (open) {
      wasLocalPendingRef.current = group.status === 'local_pending';
      setCopied(false);
      setCopyError(false);
      setShareError(false);
      setSyncAttempted(false);
      setSyncedFromLocalPending(false);
    } else if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (open && wasLocalPendingRef.current && group.status === 'active') {
      wasLocalPendingRef.current = false;
      setSyncedFromLocalPending(true);
    }
  }, [open, group.status]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleSyncClick = () => {
    setSyncAttempted(true);
    void onSyncNow();
  };

  const handleCopyLink = async () => {
    setCopyError(false);
    setShareError(false);

    let succeeded = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(shareUrl);
        succeeded = true;
      } catch {
        succeeded = false;
      }
    }

    if (!succeeded && linkInputRef.current) {
      try {
        linkInputRef.current.focus();
        linkInputRef.current.select();
        succeeded = document.execCommand('copy');
      } catch {
        succeeded = false;
      }
    }

    if (succeeded) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, COPIED_FEEDBACK_MS);
    } else {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
      setCopyError(true);
    }
  };

  const handleSystemShare = async () => {
    if (!canSystemShare) {
      return;
    }
    setShareError(false);
    setCopyError(false);

    try {
      await navigator.share({
        title: groupName,
        url: shareUrl,
      });
    } catch (error) {
      if (!isShareAbortError(error)) {
        setShareError(true);
      }
    }
  };

  const handleLinkFieldSelect = (event: Event) => {
    if (event.currentTarget instanceof HTMLInputElement) {
      event.currentTarget.select();
    }
  };

  const localPendingSyncError =
    syncAttempted && !syncing && group.status === 'local_pending'
      ? lastSyncOutcome?.status === 'conflict'
        ? t('share.syncFailedConflict')
        : lastSyncOutcome?.status === 'offline_or_error'
          ? t('share.syncFailedOffline')
          : null
      : null;

  return (
    <BottomSheet open={open} onClose={onClose} title={t('share.title')}>
      <div class="space-y-4">
        {/* Status-dependent transparency banners */}
        {notice?.kind === 'local_pending' ? (
          <div
            role="alert"
            class="space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-start dark:border-amber-700/70 dark:bg-amber-950/40"
          >
            <div class="flex items-start gap-2.5">
              <AlertTriangleIcon class="mt-0.5 size-5 shrink-0 text-amber-700 dark:text-amber-400" />
              <div class="min-w-0 flex-1 space-y-1">
                <p class="text-sm font-semibold text-amber-950 dark:text-amber-100">
                  {t('share.localPendingTitle')}
                </p>
                <p class="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                  {t('share.localPendingBody')}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSyncClick}
              disabled={syncing}
              class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 disabled:opacity-65 dark:bg-amber-500 dark:text-zinc-950 dark:hover:bg-amber-400"
            >
              <RefreshIcon class={`size-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? t('share.syncingButton') : t('share.syncNowButton')}</span>
            </button>

            {localPendingSyncError ? (
              <p class="text-xs font-medium text-amber-900 dark:text-amber-300">
                {localPendingSyncError}
              </p>
            ) : null}
          </div>
        ) : null}

        {syncedFromLocalPending && group.status === 'active' ? (
          <div
            role="status"
            class="flex items-start gap-2.5 rounded-2xl border border-emerald-300/80 bg-emerald-50 px-4 py-3 text-start text-xs text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            <CheckIcon class="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
            <p class="leading-relaxed font-medium">{t('share.syncSuccessNotice')}</p>
          </div>
        ) : null}

        {notice?.kind === 'active_pending' ? (
          <div
            role="status"
            class="flex items-start gap-2.5 rounded-2xl border border-amber-300/70 bg-amber-50/80 px-4 py-3 text-start text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
          >
            <InfoIcon class="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <p class="leading-relaxed">
              {notice.pendingCount === 1
                ? t('share.activePendingSingle')
                : t('share.activePendingMany', { count: notice.pendingCount })}
            </p>
          </div>
        ) : null}

        {notice?.kind === 'expired' ? (
          <div
            role="status"
            class="flex items-start gap-2.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-3.5 text-start dark:border-amber-700/60 dark:bg-amber-950/35"
          >
            <AlertTriangleIcon class="mt-0.5 size-5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div class="space-y-1">
              <p class="text-sm font-semibold text-amber-950 dark:text-amber-100">
                {t('share.expiredTitle')}
              </p>
              <p class="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                {t('share.expiredBody')}
              </p>
            </div>
          </div>
        ) : null}

        {/* Scannable QR code on a solid white card for reliable camera detection in dark mode */}
        {qrSvg ? (
          <div class="flex flex-col items-center gap-2.5 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-5 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div class="rounded-2xl border border-zinc-200/90 bg-white p-2.5 shadow-xs">
              <svg
                role="img"
                aria-label={t('share.qrCodeAriaLabel', { name: groupName })}
                viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                shape-rendering="crispEdges"
                class="block size-52"
              >
                <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
                <path d={qrSvg.pathData} fill="#09090b" />
              </svg>
            </div>
            <p class="text-center text-xs text-zinc-600 dark:text-zinc-400">
              {t('share.qrCodeHint')}
            </p>
          </div>
        ) : null}

        {/* Primary copy & system share actions */}
        <div class={`grid gap-2.5 ${canSystemShare && showQrCode ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            class={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
              showQrCode
                ? 'bg-emerald-600 text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400'
                : 'border border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {copied ? <CheckIcon class="size-4" /> : <CopyIcon class="size-4" />}
            <span>{copied ? t('share.copiedButton') : t('share.copyLinkButton')}</span>
          </button>

          {canSystemShare && showQrCode ? (
            <button
              type="button"
              onClick={() => void handleSystemShare()}
              class="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-sm font-semibold text-zinc-900 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              <ShareIcon class="size-4" />
              <span>{t('share.systemShareButton')}</span>
            </button>
          ) : null}
        </div>

        <div aria-live="polite" class="space-y-1">
          {copyError ? (
            <p class="text-start text-xs text-rose-700 dark:text-rose-400">
              {t('share.copyFailedHint')}
            </p>
          ) : null}
          {shareError ? (
            <p class="text-start text-xs text-rose-700 dark:text-rose-400">
              {t('share.systemShareFailedHint')}
            </p>
          ) : null}
        </div>

        {/* Read-only link input as manual copy fallback */}
        <div class="space-y-1.5 text-start">
          <label
            for={linkFieldId}
            class="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
          >
            {t('share.linkFieldLabel')}
          </label>
          <div dir="ltr" class="relative">
            <input
              ref={linkInputRef}
              id={linkFieldId}
              type="text"
              readOnly
              value={shareUrl}
              onFocus={handleLinkFieldSelect}
              onClick={handleLinkFieldSelect}
              spellcheck={false}
              class="peer min-h-11 w-full rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-800 select-all focus:border-emerald-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
            />
            <span
              aria-hidden="true"
              class="pointer-events-none absolute inset-y-px end-px w-12 rounded-e-[11px] bg-linear-to-l from-zinc-50 via-zinc-50/85 to-transparent transition-opacity peer-focus:opacity-0 dark:from-zinc-950 dark:via-zinc-950/85"
            />
          </div>
        </div>

        {/* Trust notice for active / local_pending groups */}
        {showQrCode ? (
          <p class="flex items-start gap-2 rounded-xl bg-zinc-100/80 px-3.5 py-2.5 text-start text-xs leading-relaxed text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-400">
            <InfoIcon class="mt-0.5 size-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
            <span>{t('share.trustNotice')}</span>
          </p>
        ) : null}
      </div>
    </BottomSheet>
  );
}
