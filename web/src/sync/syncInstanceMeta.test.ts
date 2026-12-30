import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FsplitStorage, openFsplitStorage } from '../storage';
import { FetchApiClient, parseMetaLimits, SyncEngine } from './index';
import { MockServer, nextDbName } from './syncTestFixtures';
describe('SyncEngine lifecycle & synchronization', () => {
  let server: MockServer;
  let storageA: FsplitStorage;
  let engineA: SyncEngine;

  beforeEach(async () => {
    server = new MockServer();
    storageA = await openFsplitStorage(nextDbName());

    const apiA = new FetchApiClient({ fetchFn: server.fetchFn, baseUrl: 'https://fsplit.test' });
    engineA = new SyncEngine({ storage: storageA, api: apiA });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storageA.close();
  });

  it('fetches, dismisses, and re-shows operator announcements when the announcement ID changes', async () => {
    server.announcement = {
      id: 'hash-1',
      text: 'Wartung am **Sonntag** unter [Status](https://status.example.org).',
    };

    const first = await engineA.fetchInstanceMeta();
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.announcement?.id).toBe('hash-1');
      expect(first.announcement?.tokens).toEqual([
        { type: 'text', text: 'Wartung am ' },
        { type: 'bold', text: 'Sonntag' },
        { type: 'text', text: ' unter ' },
        { type: 'link', label: 'Status', href: 'https://status.example.org/' },
        { type: 'text', text: '.' },
      ]);
    }

    await engineA.dismissAnnouncement('hash-1');
    const dismissed = await engineA.fetchInstanceMeta();
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.announcement).toBeNull();
    }

    // New announcement text/ID reappears automatically.
    server.announcement = { id: 'hash-2', text: 'Update *abgeschlossen*.' };
    const second = await engineA.fetchInstanceMeta();
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.announcement?.id).toBe('hash-2');
    }

    // Offline mode never serves stale announcements.
    server.offline = true;
    expect(await engineA.fetchInstanceMeta()).toEqual({ ok: false });
  });

  it('fetches and caches normalized popularCurrencies in appState and preserves cache offline', async () => {
    server.announcement = { id: 'hash-meta-1', text: 'Wartung' };
    server.popularCurrencies = [' chf ', 'eur', 'CHF', 'INVALID', 'usd'];

    const first = await engineA.fetchInstanceMeta();
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.announcement?.id).toBe('hash-meta-1');
      expect(first.popularCurrencies).toEqual(['CHF', 'EUR', 'USD']);
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(
      JSON.stringify(['CHF', 'EUR', 'USD']),
    );

    // Offline errors return { ok: false } without clearing cached popular currencies.
    server.offline = true;
    const offlineResult = await engineA.fetchInstanceMeta();
    expect(offlineResult).toEqual({ ok: false });
    expect(await storageA.getAppState('popularCurrencies')).toBe(
      JSON.stringify(['CHF', 'EUR', 'USD']),
    );

    // Reconnecting with updated server config overwrites the cache cleanly.
    server.offline = false;
    server.popularCurrencies = ['USD', 'EUR'];
    const refreshed = await engineA.fetchInstanceMeta();
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      expect(refreshed.popularCurrencies).toEqual(['USD', 'EUR']);
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['USD', 'EUR']));
  });

  it('keeps previously cached popularCurrencies when /api/v1/meta sends empty or invalid codes', async () => {
    server.popularCurrencies = ['CHF', 'EUR'];
    await engineA.fetchInstanceMeta();

    server.popularCurrencies = [];
    const empty = await engineA.fetchInstanceMeta();
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.popularCurrencies).toBeUndefined();
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['CHF', 'EUR']));

    server.popularCurrencies = ['INVALID'];
    const invalid = await engineA.fetchInstanceMeta();
    expect(invalid.ok).toBe(true);
    if (invalid.ok) {
      expect(invalid.popularCurrencies).toBeUndefined();
    }
    expect(await storageA.getAppState('popularCurrencies')).toBe(JSON.stringify(['CHF', 'EUR']));
  });

  it('defensively validates legal URLs from /api/v1/meta without persisting them to IndexedDB', async () => {
    const setAppStateSpy = vi.spyOn(storageA, 'setAppState');
    server.popularCurrencies = ['EUR'];
    server.legal = {
      privacyUrl: '  https://legal.example.com/privacy  ',
      imprintUrl: 'javascript:alert(1)',
    };

    const result = await engineA.fetchInstanceMeta();
    expect(result).toEqual({
      ok: true,
      announcement: null,
      popularCurrencies: ['EUR'],
      legal: {
        privacyUrl: 'https://legal.example.com/privacy',
        imprintUrl: null,
      },
      limits: {
        groupTtlDays: null,
        groupMaxEvents: null,
      },
    });
    expect(setAppStateSpy).toHaveBeenCalledTimes(2);
    expect(setAppStateSpy).toHaveBeenCalledWith('popularCurrencies', JSON.stringify(['EUR']));
    expect(setAppStateSpy).toHaveBeenCalledWith(
      'instanceLimits',
      JSON.stringify({ groupTtlDays: null, groupMaxEvents: null }),
    );
  });

  it('treats missing or malformed legal payloads from /api/v1/meta as null links', async () => {
    server.legal = undefined;
    const missing = await engineA.fetchInstanceMeta();
    expect(missing).toMatchObject({
      ok: true,
      legal: { privacyUrl: null, imprintUrl: null },
    });

    const malformedApi = new FetchApiClient({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            protocolVersion: 1,
            announcement: null,
            legal: { privacyUrl: 42, imprintUrl: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      baseUrl: 'https://fsplit.test',
    });
    const malformedEngine = new SyncEngine({ storage: storageA, api: malformedApi });
    const malformed = await malformedEngine.fetchInstanceMeta();
    expect(malformed).toMatchObject({
      ok: true,
      legal: { privacyUrl: null, imprintUrl: null },
    });
  });
});

describe('/api/v1/meta limits parsing', () => {
  it('parses valid limits, nulls, missing limits, and invalid values defensively', async () => {
    const cases: Array<{
      body: Record<string, unknown>;
      expected: { groupTtlDays: number | null; groupMaxEvents: number | null };
    }> = [
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 365, groupMaxEvents: 5000 },
        },
        expected: { groupTtlDays: 365, groupMaxEvents: 5000 },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: null, groupMaxEvents: null },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: { protocolVersion: 1, announcement: null },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 0, groupMaxEvents: -10 },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
      {
        body: {
          protocolVersion: 1,
          announcement: null,
          limits: { groupTtlDays: 12.5, groupMaxEvents: '5000' },
        },
        expected: { groupTtlDays: null, groupMaxEvents: null },
      },
    ];

    for (const tc of cases) {
      const api = new FetchApiClient({
        fetchFn: async () =>
          new Response(JSON.stringify(tc.body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      const storage = await openFsplitStorage(`test-meta-limits-${crypto.randomUUID()}`);
      try {
        const engine = new SyncEngine({ storage, api });
        const meta = await engine.fetchInstanceMeta();
        expect(meta.ok).toBe(true);
        if (meta.ok) {
          expect(meta.limits).toEqual(tc.expected);
        }
      } finally {
        storage.close();
      }
    }

    expect(parseMetaLimits(null)).toEqual({ groupTtlDays: null, groupMaxEvents: null });
    expect(parseMetaLimits({ groupTtlDays: Number.NaN, groupMaxEvents: Infinity })).toEqual({
      groupTtlDays: null,
      groupMaxEvents: null,
    });
  });
});
