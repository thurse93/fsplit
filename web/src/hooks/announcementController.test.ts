import { describe, expect, it, vi } from 'vitest';
import type { ActiveAnnouncement } from '../sync/engine';
import { AnnouncementController } from './announcementController';

function makeAnnouncement(id: string, text: string): ActiveAnnouncement {
  return {
    id,
    text,
    tokens: [{ type: 'text', text }],
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('AnnouncementController', () => {
  it('shows active announcement on refresh and clears it when offline/null', async () => {
    const a1 = makeAnnouncement('hash-1', 'Maintenance tonight');
    const fetchAnnouncement = vi
      .fn<() => Promise<ActiveAnnouncement | null>>()
      .mockResolvedValueOnce(a1)
      .mockResolvedValueOnce(null);
    const dismissAnnouncement = vi.fn<(id: string) => Promise<void>>().mockResolvedValue();
    const states: Array<ActiveAnnouncement | null> = [];

    const controller = new AnnouncementController({
      fetchAnnouncement,
      dismissAnnouncement,
      onChange: (next) => states.push(next),
    });

    await controller.refresh();
    await controller.refresh();

    expect(states).toEqual([a1, null]);
  });

  it('dismisses immediately, persists the ID, and shows a new announcement if the hash changes', async () => {
    const a1 = makeAnnouncement('hash-1', 'First notice');
    const a2 = makeAnnouncement('hash-2', 'Updated notice');
    const fetchAnnouncement = vi
      .fn<() => Promise<ActiveAnnouncement | null>>()
      .mockResolvedValueOnce(a1)
      .mockResolvedValueOnce(a1)
      .mockResolvedValueOnce(a2);
    const dismissAnnouncement = vi.fn<(id: string) => Promise<void>>().mockResolvedValue();
    const states: Array<ActiveAnnouncement | null> = [];

    const controller = new AnnouncementController({
      fetchAnnouncement,
      dismissAnnouncement,
      onChange: (next) => states.push(next),
    });

    await controller.refresh();
    await controller.dismiss();
    // Returning the same ID must not resurrect the dismissed banner.
    await controller.refresh();
    // A changed announcement ID must appear again.
    await controller.refresh();

    expect(dismissAnnouncement).toHaveBeenCalledWith('hash-1');
    expect(states).toEqual([a1, null, a2]);
  });

  it('ignores in-flight refresh responses that finish after dismiss or a newer refresh', async () => {
    const first = createDeferred<ActiveAnnouncement | null>();
    const second = createDeferred<ActiveAnnouncement | null>();
    const a1 = makeAnnouncement('hash-1', 'Old');
    const a2 = makeAnnouncement('hash-2', 'New');

    const fetchAnnouncement = vi
      .fn<() => Promise<ActiveAnnouncement | null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const dismissAnnouncement = vi.fn<(id: string) => Promise<void>>().mockResolvedValue();
    const states: Array<ActiveAnnouncement | null> = [];

    const controller = new AnnouncementController({
      fetchAnnouncement,
      dismissAnnouncement,
      onChange: (next) => states.push(next),
    });

    const p1 = controller.refresh();
    const p2 = controller.refresh();
    second.resolve(a2);
    await p2;
    first.resolve(a1);
    await p1;

    expect(states).toEqual([a2]);
  });

  it('does not notify listeners after dispose', async () => {
    const pending = createDeferred<ActiveAnnouncement | null>();
    const onChange = vi.fn();

    const controller = new AnnouncementController({
      fetchAnnouncement: () => pending.promise,
      dismissAnnouncement: async () => {},
      onChange,
    });

    const run = controller.refresh();
    controller.dispose();
    pending.resolve(makeAnnouncement('hash-1', 'Late'));
    await run;

    expect(onChange).not.toHaveBeenCalled();
  });
});
