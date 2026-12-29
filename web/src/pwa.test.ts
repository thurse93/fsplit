import { describe, expect, it, vi } from 'vitest';
import {
  registerSilentPwa,
  requestPersistentStorage,
  ServiceWorkerContainerLike,
  ServiceWorkerRegistrationLike,
  type VisibilityDocumentLike,
} from './pwa';

function createFakeDoc(initialState: DocumentVisibilityState = 'visible') {
  let state: DocumentVisibilityState = initialState;
  const listeners = new Set<() => void>();

  const doc: VisibilityDocumentLike = {
    get visibilityState() {
      return state;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };

  return {
    doc,
    setVisibility(next: DocumentVisibilityState) {
      state = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

describe('requestPersistentStorage', () => {
  it('returns false when StorageManager is unavailable', async () => {
    await expect(requestPersistentStorage(undefined)).resolves.toBe(false);
    await expect(requestPersistentStorage({})).resolves.toBe(false);
  });

  it('skips persist() when storage is already persisted', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    const persisted = vi.fn().mockResolvedValue(true);

    await expect(requestPersistentStorage({ persisted, persist })).resolves.toBe(true);
    expect(persisted).toHaveBeenCalledTimes(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it('calls persist() when not yet persisted and swallows rejections', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    const persisted = vi.fn().mockResolvedValue(false);

    await expect(requestPersistentStorage({ persisted, persist })).resolves.toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);

    const failingPersist = vi.fn().mockRejectedValue(new Error('denied'));
    await expect(requestPersistentStorage({ persist: failingPersist })).resolves.toBe(false);
  });
});

describe('registerSilentPwa', () => {
  it('does nothing when disabled', () => {
    const register = vi.fn();
    const fake = createFakeDoc();

    const dispose = registerSilentPwa({
      enabled: false,
      serviceWorker: { register },
      doc: fake.doc,
    });

    expect(register).not.toHaveBeenCalled();
    expect(fake.listenerCount()).toBe(0);
    dispose();
  });

  it('registers /sw.js and checks for updates silently on visibilitychange to visible', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const register = vi.fn().mockResolvedValue({ update });
    const fake = createFakeDoc('hidden');

    const dispose = registerSilentPwa({
      enabled: true,
      serviceWorker: { register },
      doc: fake.doc,
    });

    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    await Promise.resolve();

    fake.setVisibility('hidden');
    expect(update).not.toHaveBeenCalled();

    fake.setVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);

    dispose();
    expect(fake.listenerCount()).toBe(0);
    fake.setVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('runs a queued update check if visibility returns before registration settles', async () => {
    let resolveReg!: (value: { update: () => Promise<void> }) => void;
    const update = vi.fn().mockRejectedValue(new Error('offline'));
    const register = vi.fn(
      () =>
        new Promise<{ update: () => Promise<void> }>((resolve) => {
          resolveReg = resolve;
        }),
    );
    const fake = createFakeDoc('hidden');

    const dispose = registerSilentPwa({
      enabled: true,
      serviceWorker: { register },
      doc: fake.doc,
    });

    fake.setVisibility('visible');
    expect(update).not.toHaveBeenCalled();

    resolveReg({ update });
    await Promise.resolve();
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);

    dispose();
  });

  it('checks for SW update on visibilitychange', async () => {
    const update = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const registration: ServiceWorkerRegistrationLike = { update };

    let resolveRegister: ((reg: ServiceWorkerRegistrationLike) => void) | undefined;
    const register = vi.fn(
      () =>
        new Promise<ServiceWorkerRegistrationLike>((resolve) => {
          resolveRegister = resolve;
        }),
    );
    const serviceWorker: ServiceWorkerContainerLike = { register };

    const listeners = new Set<() => void>();
    let visibilityState: DocumentVisibilityState = 'hidden';
    const doc: VisibilityDocumentLike = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: vi.fn((type, listener) => {
        if (type === 'visibilitychange') {
          listeners.add(listener);
        }
      }),
      removeEventListener: vi.fn((type, listener) => {
        if (type === 'visibilitychange') {
          listeners.delete(listener);
        }
      }),
    };

    const fireVisibilityChange = (nextState: DocumentVisibilityState) => {
      visibilityState = nextState;
      for (const listener of listeners) {
        listener();
      }
    };

    const dispose = registerSilentPwa({
      enabled: true,
      serviceWorker,
      doc,
    });

    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(update).not.toHaveBeenCalled();

    // Returning to foreground before register() settles queues one update check.
    fireVisibilityChange('visible');
    expect(update).not.toHaveBeenCalled();

    resolveRegister?.(registration);
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);

    // Backgrounding must not trigger an update check.
    fireVisibilityChange('hidden');
    expect(update).toHaveBeenCalledTimes(1);

    // Returning to foreground after registration triggers another update check,
    // and rejected update() calls are swallowed silently.
    update.mockRejectedValueOnce(new Error('offline'));
    fireVisibilityChange('visible');
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(2);

    // Cleanup detaches the listener and ignores subsequent visibility events.
    dispose();
    expect(doc.removeEventListener).toHaveBeenCalledTimes(1);
    fireVisibilityChange('visible');
    expect(update).toHaveBeenCalledTimes(2);
  });
});
