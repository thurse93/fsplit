import { useI18n } from '../i18n';
import type { ActiveAnnouncement } from '../sync/engine';
import { CloseIcon, InfoIcon } from './Icons';

export interface AnnouncementBannerProps {
  readonly announcement: ActiveAnnouncement;
  readonly onDismiss: () => void;
}

/**
 * Safely renders a server-provided operator announcement from pre-parsed tokens
 * without any HTML interpretation. Supports bold, italic, and http(s) links only.
 */
export function AnnouncementBanner({ announcement, onDismiss }: AnnouncementBannerProps) {
  const { t } = useI18n();

  return (
    <aside
      aria-label={t('announcement.regionAriaLabel')}
      class="border-b border-sky-200/90 bg-sky-50 text-sky-950 dark:border-sky-900/70 dark:bg-sky-950/55 dark:text-sky-100"
    >
      <div class="flex items-start gap-2.5 py-1.5 ps-4 pe-1.5">
        <InfoIcon class="mt-3 size-4 shrink-0 text-sky-700 dark:text-sky-300" />

        <p class="min-w-0 flex-1 py-2.5 text-start text-xs leading-relaxed break-words">
          {announcement.tokens.map((token, index) => {
            switch (token.type) {
              case 'bold':
                return (
                  <strong key={index} class="font-semibold">
                    {token.text}
                  </strong>
                );
              case 'italic':
                return (
                  <em key={index} class="italic">
                    {token.text}
                  </em>
                );
              case 'link':
                return (
                  <a
                    key={index}
                    href={token.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium text-sky-900 underline decoration-sky-500/70 underline-offset-2 transition-colors hover:text-sky-700 focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:text-sky-200 dark:decoration-sky-400/70 dark:hover:text-sky-100 dark:focus-visible:outline-sky-400"
                  >
                    {token.label}
                  </a>
                );
              case 'text':
                return <span key={index}>{token.text}</span>;
            }
          })}
        </p>

        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('announcement.dismissAriaLabel')}
          class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-sky-800 transition-colors hover:bg-sky-200/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:text-sky-200 dark:hover:bg-sky-900/60 dark:focus-visible:outline-sky-400"
        >
          <CloseIcon class="size-4" />
        </button>
      </div>
    </aside>
  );
}
