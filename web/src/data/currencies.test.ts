import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CURRENCY_CODE,
  DEFAULT_POPULAR_CURRENCY_CODES,
  getCurrencyMinorUnitDigits,
  getDefaultCurrencyCode,
  getLocalizedCurrencyName,
  getPartitionedCurrencies,
  getSupportedCurrencyCodes,
  isSupportedCurrencyCode,
  resetCurrencyCachesForTesting,
  resolvePopularCurrencyCodes,
  searchCurrencies,
} from './currencies';

type IntlWithSupportedValues = typeof Intl & {
  supportedValuesOf?: (key: 'currency') => string[];
};

const originalSupportedValuesOf = (Intl as IntlWithSupportedValues).supportedValuesOf;
const originalDisplayNames = Intl.DisplayNames;
const originalNumberFormat = Intl.NumberFormat;

afterEach(() => {
  Object.defineProperty(Intl, 'supportedValuesOf', {
    value: originalSupportedValuesOf,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(Intl, 'DisplayNames', {
    value: originalDisplayNames,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(Intl, 'NumberFormat', {
    value: originalNumberFormat,
    writable: true,
    configurable: true,
  });
  resetCurrencyCachesForTesting();
});

describe('currencies', () => {
  it('returns unique valid 3-letter ISO-4217 codes and excludes non-circulating codes', () => {
    const codes = getSupportedCurrencyCodes();
    const seen = new Set<string>();

    expect(codes.length).toBeGreaterThanOrEqual(DEFAULT_POPULAR_CURRENCY_CODES.length);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      expect(seen.has(code)).toBe(false);
      seen.add(code);
    }

    expect(seen.has('EUR')).toBe(true);
    expect(seen.has('USD')).toBe(true);
    expect(seen.has('XTS')).toBe(false);
    expect(seen.has('XXX')).toBe(false);
    expect(seen.has('XDR')).toBe(false);

    const { popular, other } = getPartitionedCurrencies('en');
    expect(popular.length + other.length).toBe(codes.length);
    const popularSet = new Set(popular.map((c) => c.code));
    expect(other.some((c) => popularSet.has(c.code))).toBe(false);
  });

  it('pins default popular currencies at the top and selects EUR by default', () => {
    const { popular } = getPartitionedCurrencies('en');
    expect(popular.slice(0, 4).map((c) => c.code)).toEqual(['EUR', 'USD', 'CHF', 'GBP']);
    expect(getDefaultCurrencyCode()).toBe(DEFAULT_CURRENCY_CODE);
    expect(isSupportedCurrencyCode('eur')).toBe(true);
    expect(isSupportedCurrencyCode('  chf ')).toBe(true);
    expect(isSupportedCurrencyCode('ZZZ')).toBe(false);
  });

  it('supports custom popular currency codes and uses the first valid code as default', () => {
    const custom = ['chf', ' jpy ', 'CHF', 'ZZZ', 'INVALID', 'EUR'];

    expect(resolvePopularCurrencyCodes(custom)).toEqual(['CHF', 'JPY', 'EUR']);
    expect(getDefaultCurrencyCode(custom)).toBe('CHF');

    const { popular, other } = getPartitionedCurrencies('de', custom);
    expect(popular.map((c) => c.code)).toEqual(['CHF', 'JPY', 'EUR']);
    expect(other.some((c) => c.code === 'CHF' || c.code === 'JPY' || c.code === 'EUR')).toBe(false);

    // Explicit empty array disables pinning while keeping EUR as default currency.
    const emptyPartition = getPartitionedCurrencies('en', []);
    expect(emptyPartition.popular).toEqual([]);
    expect(emptyPartition.other.length).toBe(getSupportedCurrencyCodes().length);
    expect(getDefaultCurrencyCode([])).toBe(DEFAULT_CURRENCY_CODE);

    // Unknown-only configuration falls back cleanly to EUR.
    expect(getDefaultCurrencyCode(['ZZZ', 'XXX'])).toBe(DEFAULT_CURRENCY_CODE);
  });

  it('resolves minor unit digits lazily via Intl.NumberFormat with clamping and fallback', () => {
    expect(getCurrencyMinorUnitDigits('EUR')).toBe(2);
    expect(getCurrencyMinorUnitDigits('USD')).toBe(2);
    expect(getCurrencyMinorUnitDigits('jpy')).toBe(0);
    expect(getCurrencyMinorUnitDigits('KRW')).toBe(0);
    expect(getCurrencyMinorUnitDigits('KWD')).toBe(3);
    expect(getCurrencyMinorUnitDigits('BHD')).toBe(3);
    expect(getCurrencyMinorUnitDigits('invalid')).toBe(2);

    // Clamps out-of-range digits from unusual runtimes to 0..4.
    resetCurrencyCachesForTesting();
    function OverMaxNumberFormat() {
      return {
        resolvedOptions: () => ({ maximumFractionDigits: 6 }),
      };
    }
    Object.defineProperty(Intl, 'NumberFormat', {
      value: OverMaxNumberFormat,
      writable: true,
      configurable: true,
    });
    expect(getCurrencyMinorUnitDigits('EUR')).toBe(4);

    // Falls back to 2 if Intl.NumberFormat throws.
    resetCurrencyCachesForTesting();
    function ThrowingNumberFormat() {
      throw new RangeError('Unsupported currency');
    }
    Object.defineProperty(Intl, 'NumberFormat', {
      value: ThrowingNumberFormat,
      writable: true,
      configurable: true,
    });
    expect(getCurrencyMinorUnitDigits('JPY')).toBe(2);
  });

  it('ranks exact code matches first and matches localized and English names', () => {
    const usdResults = searchCurrencies('usd', 'en');
    expect(usdResults[0]?.code).toBe('USD');

    const yenResults = searchCurrencies('yen', 'en');
    expect(yenResults.some((c) => c.code === 'JPY')).toBe(true);

    const francResultsDe = searchCurrencies('franken', 'de');
    expect(francResultsDe.some((c) => c.code === 'CHF')).toBe(true);

    // Searching with English name still works when the UI locale is German.
    const francResultsEnInDe = searchCurrencies('swiss franc', 'de');
    expect(francResultsEnInDe.some((c) => c.code === 'CHF')).toBe(true);

    // Ties preserve the configured popular order.
    const dollarResults = searchCurrencies('dollar', 'en', ['AUD', 'CAD', 'USD']);
    expect(dollarResults.slice(0, 3).map((c) => c.code)).toEqual(['AUD', 'CAD', 'USD']);

    expect(searchCurrencies('   ', 'en')).toHaveLength(getSupportedCurrencyCodes().length);
    expect(searchCurrencies('zzzz-nonexistent', 'en')).toEqual([]);
  });

  it('falls back to built-in popular codes when Intl.supportedValuesOf is unavailable or fails', () => {
    Object.defineProperty(Intl, 'supportedValuesOf', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    resetCurrencyCachesForTesting();

    const fallbackCodes = getSupportedCurrencyCodes();
    expect(fallbackCodes).toEqual([...DEFAULT_POPULAR_CURRENCY_CODES].sort());
    expect(getDefaultCurrencyCode()).toBe('EUR');

    Object.defineProperty(Intl, 'supportedValuesOf', {
      value: () => {
        throw new Error('unsupported');
      },
      writable: true,
      configurable: true,
    });
    resetCurrencyCachesForTesting();

    expect(getSupportedCurrencyCodes()).toEqual([...DEFAULT_POPULAR_CURRENCY_CODES].sort());
  });

  it('falls back to uppercase ISO code when Intl.DisplayNames is unavailable', () => {
    expect(getLocalizedCurrencyName('CHF', 'de').toLowerCase()).toContain('franken');

    Object.defineProperty(Intl, 'DisplayNames', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    resetCurrencyCachesForTesting();

    expect(getLocalizedCurrencyName('chf', 'de')).toBe('CHF');
  });
});
