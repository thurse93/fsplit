import { describe, expect, it, vi } from 'vitest';
import type { ActiveAnnouncement, InstanceMetaResult } from '../sync/engine';
import { InstanceMetaController } from './instanceMetaController';

function makeAnnouncement(id: string, text: string): ActiveAnnouncement {
  return { id, text, tokens: [{ type: 'text', text }] };
}

describe('InstanceMetaController', () => {
  it('updates both announcement and popularCurrencies from a single fetch', async () => {
    const announcements: Array<ActiveAnnouncement | null> = [];
    const currencies: Array<readonly string[] | undefined> = [];

    const controller = new InstanceMetaController({
      initialPopularCurrencies: ['USD', 'EUR'],
      fetchMeta: async () => ({
        ok: true,
        announcement: makeAnnouncement('a1', 'Maintenance'),
        popularCurrencies: ['CHF', 'EUR'],
      }),
      dismissAnnouncement: vi.fn(async () => {}),
      onAnnouncementChange: (next) => announcements.push(next),
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    await controller.refresh();

    expect(announcements).toEqual([makeAnnouncement('a1', 'Maintenance')]);
    expect(currencies).toEqual([['CHF', 'EUR']]);
  });

  it('clears announcement offline/on error while preserving cached popularCurrencies', async () => {
    const announcements: Array<ActiveAnnouncement | null> = [];
    const currencies: Array<readonly string[] | undefined> = [];
    let online = true;

    const controller = new InstanceMetaController({
      initialPopularCurrencies: ['USD'],
      fetchMeta: async () =>
        online
          ? {
              ok: true,
              announcement: makeAnnouncement('a1', 'Online notice'),
              popularCurrencies: ['CHF', 'EUR'],
            }
          : { ok: false },
      dismissAnnouncement: vi.fn(async () => {}),
      onAnnouncementChange: (next) => announcements.push(next),
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    await controller.refresh();
    online = false;
    await controller.refresh();

    expect(announcements).toEqual([makeAnnouncement('a1', 'Online notice'), null]);
    expect(currencies).toEqual([['CHF', 'EUR']]);
  });

  it('does not resurrect a dismissed announcement from an in-flight refresh but still updates currencies', async () => {
    const announcements: Array<ActiveAnnouncement | null> = [];
    const currencies: Array<readonly string[] | undefined> = [];
    let resolvePending: ((value: InstanceMetaResult) => void) | undefined;

    const fetchMeta = vi
      .fn<() => Promise<InstanceMetaResult>>()
      .mockResolvedValueOnce({
        ok: true,
        announcement: makeAnnouncement('a1', 'Banner'),
        popularCurrencies: ['USD'],
      })
      .mockImplementationOnce(
        () =>
          new Promise<InstanceMetaResult>((resolve) => {
            resolvePending = resolve;
          }),
      );

    const dismissAnnouncement = vi.fn(async () => {});

    const controller = new InstanceMetaController({
      fetchMeta,
      dismissAnnouncement,
      onAnnouncementChange: (next) => announcements.push(next),
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    await controller.refresh();
    const inFlight = controller.refresh();
    await controller.dismiss();

    resolvePending?.({
      ok: true,
      announcement: makeAnnouncement('a1', 'Banner'),
      popularCurrencies: ['GBP', 'EUR'],
    });
    await inFlight;

    expect(dismissAnnouncement).toHaveBeenCalledWith('a1');
    expect(announcements).toEqual([makeAnnouncement('a1', 'Banner'), null]);
    expect(currencies).toEqual([['USD'], ['GBP', 'EUR']]);
  });

  it('ignores stale out-of-order responses', async () => {
    const announcements: Array<ActiveAnnouncement | null> = [];
    const currencies: Array<readonly string[] | undefined> = [];
    const resolvers: Array<(value: InstanceMetaResult) => void> = [];

    const controller = new InstanceMetaController({
      fetchMeta: () =>
        new Promise<InstanceMetaResult>((resolve) => {
          resolvers.push(resolve);
        }),
      dismissAnnouncement: vi.fn(async () => {}),
      onAnnouncementChange: (next) => announcements.push(next),
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    const first = controller.refresh();
    const second = controller.refresh();

    resolvers[1]?.({
      ok: true,
      announcement: makeAnnouncement('a2', 'Newer'),
      popularCurrencies: ['JPY', 'USD'],
    });
    await second;

    resolvers[0]?.({
      ok: true,
      announcement: makeAnnouncement('a1', 'Stale'),
      popularCurrencies: ['CHF'],
    });
    await first;

    expect(announcements).toEqual([makeAnnouncement('a2', 'Newer')]);
    expect(currencies).toEqual([['JPY', 'USD']]);
  });
});
