import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import type { ActiveAnnouncement, InstanceLegalLinks, InstanceLimits } from '../sync/engine';
import { EMPTY_INSTANCE_LEGAL_LINKS, InstanceMetaController } from './instanceMetaController';

export interface UseInstanceMetaResult {
  readonly announcement: ActiveAnnouncement | null;
  readonly popularCurrencies: readonly string[] | undefined;
  readonly legal: InstanceLegalLinks;
  readonly limits: InstanceLimits;
  readonly dismissAnnouncement: () => void;
}

/**
 * Loads `/api/v1/meta` at app startup, on foreground return (`visibilitychange`),
 * and on network reconnect (`online`). Announcements clear offline/on error,
 * popular currencies and instance limits hydrate from IndexedDB cache, and legal
 * links stay in memory for the current session without IndexedDB persistence.
 */
export function useInstanceMeta(): UseInstanceMetaResult {
  const { engine, initialPopularCurrencies, initialInstanceLimits } = useAppServices();
  const [limits, setLimits] = useState<InstanceLimits>(initialInstanceLimits);
  const [announcement, setAnnouncement] = useState<ActiveAnnouncement | null>(null);
  const [popularCurrencies, setPopularCurrencies] = useState<readonly string[] | undefined>(
    initialPopularCurrencies,
  );
  const [legal, setLegal] = useState<InstanceLegalLinks>(EMPTY_INSTANCE_LEGAL_LINKS);
  const controllerRef = useRef<InstanceMetaController | null>(null);

  useEffect(() => {
    setPopularCurrencies(initialPopularCurrencies);

    const controller = new InstanceMetaController({
      initialPopularCurrencies,
      fetchMeta: () => engine.fetchInstanceMeta(),
      dismissAnnouncement: (id) => engine.dismissAnnouncement(id),
      onAnnouncementChange: (next) => setAnnouncement(next),
      onPopularCurrenciesChange: (next) => setPopularCurrencies(next),
      onLegalChange: (next) => setLegal(next),
      onLimitsChange: (next) => setLimits(next),
    });
    controllerRef.current = controller;

    void controller.refresh();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void controller.refresh();
      }
    };

    const handleOnline = () => {
      void controller.refresh();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [engine, initialPopularCurrencies]);

  const dismissAnnouncement = useCallback(() => {
    void controllerRef.current?.dismiss();
  }, []);

  return { announcement, popularCurrencies, legal, limits, dismissAnnouncement };
}
