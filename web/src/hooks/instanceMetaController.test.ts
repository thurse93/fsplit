import { describe, expect, it, vi } from 'vitest';
import type {
  ActiveAnnouncement,
  InstanceLegalLinks,
  InstanceLimits,
  InstanceMetaResult,
} from '../sync/engine';
import { EMPTY_INSTANCE_LEGAL_LINKS, InstanceMetaController } from './instanceMetaController';

const EMPTY_LIMITS: InstanceLimits = {
  groupTtlDays: null,
  groupMaxEvents: null,
};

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
        legal: EMPTY_INSTANCE_LEGAL_LINKS,
        limits: EMPTY_LIMITS,
        popularCurrencies: ['CHF', 'EUR'],
      }),
      dismissAnnouncement: vi.fn(async () => {}),
      onAnnouncementChange: (next) => announcements.push(next),
      onLegalChange: () => undefined,
      onLimitsChange: () => undefined,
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
    const limitsHistory: InstanceLimits[] = [];

    const controller = new InstanceMetaController({
      initialPopularCurrencies: ['USD'],
      fetchMeta: async () =>
        online
          ? {
              ok: true,
              announcement: makeAnnouncement('a1', 'Online notice'),
              legal: EMPTY_INSTANCE_LEGAL_LINKS,
              limits: EMPTY_LIMITS,
              popularCurrencies: ['CHF', 'EUR'],
            }
          : { ok: false },
      dismissAnnouncement: vi.fn(async () => {}),
      onAnnouncementChange: (next) => announcements.push(next),
      onLegalChange: () => undefined,
      onLimitsChange: (next) => limitsHistory.push(next),
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    await controller.refresh();
    online = false;
    await controller.refresh();

    expect(announcements).toEqual([makeAnnouncement('a1', 'Online notice'), null]);
    expect(currencies).toEqual([['CHF', 'EUR']]);
    expect(limitsHistory).toEqual([EMPTY_LIMITS]);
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
        legal: EMPTY_INSTANCE_LEGAL_LINKS,
        limits: EMPTY_LIMITS,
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
      onLegalChange: () => undefined,
      onLimitsChange: () => undefined,
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    await controller.refresh();
    const inFlight = controller.refresh();
    await controller.dismiss();

    resolvePending?.({
      ok: true,
      announcement: makeAnnouncement('a1', 'Banner'),
      legal: EMPTY_INSTANCE_LEGAL_LINKS,
      limits: EMPTY_LIMITS,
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
      onLegalChange: () => undefined,
      onLimitsChange: () => undefined,
      onPopularCurrenciesChange: (next) => currencies.push(next),
    });

    const first = controller.refresh();
    const second = controller.refresh();

    resolvers[1]?.({
      ok: true,
      announcement: makeAnnouncement('a2', 'Newer'),
      legal: EMPTY_INSTANCE_LEGAL_LINKS,
      limits: EMPTY_LIMITS,
      popularCurrencies: ['JPY', 'USD'],
    });
    await second;

    resolvers[0]?.({
      ok: true,
      announcement: makeAnnouncement('a1', 'Stale'),
      legal: EMPTY_INSTANCE_LEGAL_LINKS,
      limits: EMPTY_LIMITS,
      popularCurrencies: ['CHF'],
    });
    await first;

    expect(announcements).toEqual([makeAnnouncement('a2', 'Newer')]);
    expect(currencies).toEqual([['JPY', 'USD']]);
  });

  it('updates legal links on success and retains them in memory on subsequent offline failures', async () => {
    const legalHistory: InstanceLegalLinks[] = [];
    let response: InstanceMetaResult = {
      ok: true,
      announcement: null,
      popularCurrencies: undefined,
      legal: {
        privacyUrl: 'https://legal.example.com/privacy',
        imprintUrl: null,
      },
      limits: EMPTY_LIMITS,
    };

    const controller = new InstanceMetaController({
      fetchMeta: async () => response,
      dismissAnnouncement: async () => undefined,
      onAnnouncementChange: () => undefined,
      onPopularCurrenciesChange: () => undefined,
      onLegalChange: (next) => legalHistory.push(next),
      onLimitsChange: () => undefined,
    });

    await controller.refresh();
    expect(legalHistory).toEqual([
      { privacyUrl: 'https://legal.example.com/privacy', imprintUrl: null },
    ]);

    // Offline/error refresh must retain session-loaded legal links.
    response = { ok: false };
    await controller.refresh();
    expect(legalHistory).toHaveLength(1);

    // Deduplication: identical response triggers no duplicate callback.
    response = {
      ok: true,
      announcement: null,
      popularCurrencies: undefined,
      legal: {
        privacyUrl: 'https://legal.example.com/privacy',
        imprintUrl: null,
      },
      limits: EMPTY_LIMITS,
    };
    await controller.refresh();
    expect(legalHistory).toHaveLength(1);

    // Server later removes legal links -> clears back to nulls.
    response = {
      ok: true,
      announcement: null,
      popularCurrencies: undefined,
      legal: EMPTY_INSTANCE_LEGAL_LINKS,
      limits: EMPTY_LIMITS,
    };
    await controller.refresh();
    expect(legalHistory).toEqual([
      { privacyUrl: 'https://legal.example.com/privacy', imprintUrl: null },
      { privacyUrl: null, imprintUrl: null },
    ]);

    controller.dispose();
  });

  it('ignores stale in-flight legal updates when a newer refresh finishes first', async () => {
    const legalHistory: InstanceLegalLinks[] = [];
    let resolveFirst!: (value: InstanceMetaResult) => void;
    let call = 0;

    const controller = new InstanceMetaController({
      fetchMeta: () => {
        call += 1;
        if (call === 1) {
          return new Promise<InstanceMetaResult>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          announcement: null,
          popularCurrencies: undefined,
          legal: {
            privacyUrl: 'https://legal.example.com/privacy-v2',
            imprintUrl: 'https://legal.example.com/imprint-v2',
          },
          limits: EMPTY_LIMITS,
        });
      },
      dismissAnnouncement: async () => undefined,
      onAnnouncementChange: () => undefined,
      onPopularCurrenciesChange: () => undefined,
      onLegalChange: (next) => legalHistory.push(next),
      onLimitsChange: () => undefined,
    });

    const first = controller.refresh();
    const second = controller.refresh();
    await second;

    resolveFirst({
      ok: true,
      announcement: null,
      popularCurrencies: undefined,
      legal: {
        privacyUrl: 'https://legal.example.com/stale',
        imprintUrl: null,
      },
      limits: EMPTY_LIMITS,
    });
    await first;

    expect(legalHistory).toEqual([
      {
        privacyUrl: 'https://legal.example.com/privacy-v2',
        imprintUrl: 'https://legal.example.com/imprint-v2',
      },
    ]);

    controller.dispose();
  });
});
