export interface StoragePersistLike {
  readonly persisted?: () => Promise<boolean>;
  readonly persist?: () => Promise<boolean>;
}

export interface ServiceWorkerRegistrationLike {
  update(): Promise<unknown>;
}

export interface ServiceWorkerContainerLike {
  register(
    scriptURL: string,
    options?: { readonly scope?: string },
  ): Promise<ServiceWorkerRegistrationLike>;
}

export interface VisibilityDocumentLike {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface RegisterPwaOptions {
  readonly enabled?: boolean;
  readonly swUrl?: string;
  readonly scope?: string;
  readonly serviceWorker?: ServiceWorkerContainerLike | null;
  readonly doc?: VisibilityDocumentLike | null;
}

/**
 * Requests persistent browser storage silently on a best-effort basis so
 * IndexedDB data is less likely to be evicted under storage pressure.
 */
export async function requestPersistentStorage(
  storage: StoragePersistLike | null | undefined = typeof navigator !== 'undefined'
    ? navigator.storage
    : undefined,
): Promise<boolean> {
  if (!storage || typeof storage.persist !== 'function') {
    return false;
  }

  try {
    if (typeof storage.persisted === 'function' && (await storage.persisted())) {
      return true;
    }
    return await storage.persist();
  } catch {
    return false;
  }
}

/**
 * Registers the production Service Worker silently (without update prompts or
 * forced reloads) and checks for updates whenever the app returns to foreground.
 */
export function registerSilentPwa(options: RegisterPwaOptions = {}): () => void {
  const enabled = options.enabled ?? import.meta.env.PROD;
  if (!enabled) {
    return () => undefined;
  }

  const serviceWorker =
    options.serviceWorker !== undefined
      ? options.serviceWorker
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
        : null;

  const doc =
    options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null;

  if (!serviceWorker) {
    return () => undefined;
  }

  const swUrl = options.swUrl ?? '/sw.js';
  const scope = options.scope ?? '/';

  let disposed = false;
  let registration: ServiceWorkerRegistrationLike | null = null;
  let pendingUpdateCheck = false;

  const triggerUpdate = () => {
    if (disposed || !registration) {
      return;
    }
    void registration.update().catch(() => undefined);
  };

  const handleVisibilityChange = () => {
    if (disposed || doc?.visibilityState !== 'visible') {
      return;
    }
    if (registration) {
      triggerUpdate();
    } else {
      pendingUpdateCheck = true;
    }
  };

  doc?.addEventListener('visibilitychange', handleVisibilityChange);

  void serviceWorker
    .register(swUrl, { scope })
    .then((reg) => {
      if (disposed) {
        return;
      }
      registration = reg;
      if (pendingUpdateCheck) {
        pendingUpdateCheck = false;
        triggerUpdate();
      }
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    doc?.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
