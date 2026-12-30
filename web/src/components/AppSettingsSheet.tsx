import { useEffect, useRef, useState } from 'preact/hooks';
import { SUPPORTED_LOCALES, useI18n } from '../i18n';
import type { InstanceLegalLinks } from '../sync/engine';
import { AppSettingsAboutSection } from './AppSettingsAboutSection';
import { AppSettingsTransferSection } from './AppSettingsTransferSection';
import { BottomSheet } from './BottomSheet';
import { ArrowBackIcon, CheckIcon } from './Icons';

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

type SettingsView = 'main' | 'licenses';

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
  const { locale, setLocale, t } = useI18n();

  const importTextareaRef = useRef<HTMLTextAreaElement>(null);
  const licensesButtonRef = useRef<HTMLButtonElement>(null);
  const licensesBackButtonRef = useRef<HTMLButtonElement>(null);
  const sheetBodyRef = useRef<HTMLDivElement>(null);

  const [view, setView] = useState<SettingsView>('main');

  useEffect(() => {
    if (!open) {
      setView('main');
      return;
    }
    setView('main');
  }, [open]);

  const handleCloseLicenses = () => {
    setView('main');
    window.requestAnimationFrame(() => {
      licensesButtonRef.current?.focus();
    });
  };

  const isLicensesView = view === 'licenses';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      onEscape={isLicensesView ? handleCloseLicenses : undefined}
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
        <AppSettingsAboutSection
          open={open}
          legal={legal}
          licensesView
          onOpenLicenses={() => setView('licenses')}
          licensesButtonRef={licensesButtonRef}
          licensesBackButtonRef={licensesBackButtonRef}
          bodyRef={sheetBodyRef}
        />
      ) : (
        <div class="space-y-6">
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

          <AppSettingsTransferSection
            open={open}
            initialSection={initialSection}
            importTextareaRef={importTextareaRef}
            onGroupsImported={onGroupsImported}
          />

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          <AppSettingsAboutSection
            open={open}
            legal={legal}
            licensesView={false}
            onOpenLicenses={() => setView('licenses')}
            licensesButtonRef={licensesButtonRef}
            licensesBackButtonRef={licensesBackButtonRef}
            bodyRef={sheetBodyRef}
          />
        </div>
      )}
    </BottomSheet>
  );
}
