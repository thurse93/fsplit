import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import type { ActiveAnnouncement } from '../sync/engine';
import { AnnouncementController } from './announcementController';

export interface UseAnnouncementResult {
  readonly announcement: ActiveAnnouncement | null;
  readonly dismissAnnouncement: () => void;
}

/**
 * Loads the server announcement at app startup, on foreground return (`visibilitychange`),
 * and on network reconnect (`online`). Returns null offline, on errors, or once dismissed by ID.
 */
export function useAnnouncement(): UseAnnouncementResult {
  const { engine } = useAppServices();
  const [announcement, setAnnouncement] = useState<ActiveAnnouncement | null>(null);
  const controllerRef = useRef<AnnouncementController | null>(null);

  useEffect(() => {
    const controller = new AnnouncementController({
      fetchAnnouncement: () => engine.fetchVisibleAnnouncement(),
      dismissAnnouncement: (id) => engine.dismissAnnouncement(id),
      onChange: (next) => setAnnouncement(next),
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
  }, [engine]);

  const dismissAnnouncement = useCallback(() => {
    void controllerRef.current?.dismiss();
  }, []);

  return { announcement, dismissAnnouncement };
}
