import { describe, expect, it } from 'vitest';
import {
  areCurrencyListsEqual,
  MAX_POPULAR_CURRENCIES,
  normalizePopularCurrencyCodes,
  parseStoredPopularCurrencies,
  serializePopularCurrencies,
} from './popularCurrencies';

describe('popularCurrencies helpers', () => {
  it('normalizes, filters invalid items, and deduplicates preserving order', () => {
    expect(
      normalizePopularCurrencyCodes([' chf ', 'eur', 'CHF', 'EURO', '123', 42, 'usd', 'EUR']),
    ).toEqual(['CHF', 'EUR', 'USD']);
  });

  it('returns undefined for non-arrays or empty valid lists', () => {
    expect(normalizePopularCurrencyCodes(null)).toBeUndefined();
    expect(normalizePopularCurrencyCodes('EUR')).toBeUndefined();
    expect(normalizePopularCurrencyCodes([])).toBeUndefined();
    expect(normalizePopularCurrencyCodes(['INVALID', ''])).toBeUndefined();
  });

  it('caps normalized codes at MAX_POPULAR_CURRENCIES', () => {
    const many = Array.from(
      { length: 60 },
      (_, i) =>
        `A${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`,
    );
    expect(normalizePopularCurrencyCodes(many)).toHaveLength(MAX_POPULAR_CURRENCIES);
  });

  it('round-trips through JSON storage and ignores corrupted values', () => {
    const serialized = serializePopularCurrencies(['CHF', 'EUR']);
    expect(parseStoredPopularCurrencies(serialized)).toEqual(['CHF', 'EUR']);
    expect(parseStoredPopularCurrencies(undefined)).toBeUndefined();
    expect(parseStoredPopularCurrencies('{broken')).toBeUndefined();
    expect(parseStoredPopularCurrencies('[]')).toBeUndefined();
  });

  it('compares lists by order and value', () => {
    expect(areCurrencyListsEqual(['USD', 'EUR'], ['USD', 'EUR'])).toBe(true);
    expect(areCurrencyListsEqual(['USD', 'EUR'], ['EUR', 'USD'])).toBe(false);
    expect(areCurrencyListsEqual(['USD'], undefined)).toBe(false);
    expect(areCurrencyListsEqual(undefined, undefined)).toBe(true);
  });
});
