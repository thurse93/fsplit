import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useState } from 'preact/hooks';
import { I18nProvider, resolveInitialLocale, type SupportedLocale } from '../i18n';
import { openFsplitStorage, type FsplitStorage } from '../storage';
import { FetchApiClient } from '../sync/apiClient';
import { SyncEngine, type InstanceLimits } from '../sync/engine';
import { parseStoredInstanceLimits } from '../sync/instanceLimits';
import { parseStoredPopularCurrencies } from '../sync/popularCurrencies';

export interface AppServices {
  readonly storage: FsplitStorage;
  readonly engine: SyncEngine;
  readonly initialPopularCurrencies: readonly string[] | undefined;
  readonly initialInstanceLimits: InstanceLimits;
}

type BootstrapState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly services: AppServices }
  | { readonly status: 'error'; readonly error: unknown };

const AppServicesContext = createContext<AppServices | null>(null);

function detectBrowserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') {
    return [];
  }
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

export interface AppProviderProps {
  readonly children: (bootstrap: BootstrapState) => ComponentChildren;
}

/**
 * Bootstraps IndexedDB storage, API client, SyncEngine, persisted locale,
 * and cached popular currencies once at application startup and provides
 * them via Preact context.
 */
export function AppProvider({ children }: AppProviderProps) {
  const [locale, setLocaleState] = useState<SupportedLocale>(() =>
    resolveInitialLocale(undefined, detectBrowserLanguages()),
  );
  const [bootstrap, setBootstrap] = useState<BootstrapState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    let openedStorage: FsplitStorage | null = null;

    async function init() {
      try {
        const storage = await openFsplitStorage();
        if (cancelled) {
          storage.close();
          return;
        }
        openedStorage = storage;

        const [storedLocale, storedPopularCurrencies, storedInstanceLimits] = await Promise.all([
          storage.getAppState('locale'),
          storage.getAppState('popularCurrencies'),
          storage.getAppState('instanceLimits'),
        ]);
        if (!cancelled) {
          setLocaleState(resolveInitialLocale(storedLocale, detectBrowserLanguages()));
        }

        const initialPopularCurrencies = parseStoredPopularCurrencies(storedPopularCurrencies);
        const initialInstanceLimits = parseStoredInstanceLimits(storedInstanceLimits);
        const api = new FetchApiClient();
        const engine = new SyncEngine({ storage, api });

        if (!cancelled) {
          setBootstrap({
            status: 'ready',
            services: { storage, engine, initialPopularCurrencies, initialInstanceLimits },
          });
        }
      } catch (error) {
        if (!cancelled) {
          setBootstrap({ status: 'error', error });
        }
      }
    }

    void init();

    return () => {
      cancelled = true;
      openedStorage?.close();
    };
  }, []);

  const handleLocaleChange = useCallback(
    (nextLocale: SupportedLocale) => {
      setLocaleState(nextLocale);
      if (bootstrap.status === 'ready') {
        void bootstrap.services.storage.setAppState('locale', nextLocale);
      }
    },
    [bootstrap],
  );

  const servicesValue = useMemo(
    () => (bootstrap.status === 'ready' ? bootstrap.services : null),
    [bootstrap],
  );

  return (
    <I18nProvider locale={locale} onLocaleChange={handleLocaleChange}>
      <AppServicesContext.Provider value={servicesValue}>
        {children(bootstrap)}
      </AppServicesContext.Provider>
    </I18nProvider>
  );
}

export function useAppServices(): AppServices {
  const services = useContext(AppServicesContext);
  if (!services) {
    throw new Error('useAppServices must be used after AppProvider has initialized.');
  }
  return services;
}
