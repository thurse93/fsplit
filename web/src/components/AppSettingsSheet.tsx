import { SUPPORTED_LOCALES, useI18n } from '../i18n';
import { BottomSheet } from './BottomSheet';
import { CheckIcon } from './Icons';

export interface AppSettingsSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

/**
 * App-level settings sheet.
 * Step 1 provides language selection; Step 2 will add device transfer (link export/import).
 */
export function AppSettingsSheet({ open, onClose }: AppSettingsSheetProps) {
  const { locale, setLocale, t } = useI18n();

  return (
    <BottomSheet open={open} onClose={onClose} title={t('settings.title')}>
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
    </BottomSheet>
  );
}
