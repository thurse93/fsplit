import { describe, expect, it } from 'vitest';
import {
  COMMON_CURRENCIES,
  CURRENCIES,
  DEFAULT_CURRENCY_CODE,
  OTHER_CURRENCIES,
  getCurrencyByCode,
  searchCurrencies,
} from './currencies';

describe('currencies', () => {
  it('contains only unique valid 3-letter ISO-4217 codes with valid minor units', () => {
    const seen = new Set<string>();
    for (const currency of CURRENCIES) {
      expect(currency.code).toMatch(/^[A-Z]{3}$/);
      expect(seen.has(currency.code)).toBe(false);
      seen.add(currency.code);
      expect([0, 2, 3]).toContain(currency.minorUnitDigits);
      expect(currency.name.trim().length).toBeGreaterThan(0);
    }
    expect(COMMON_CURRENCIES.length + OTHER_CURRENCIES.length).toBe(CURRENCIES.length);
  });

  it('pins common currencies at the top and preserves accurate minor units', () => {
    expect(COMMON_CURRENCIES.slice(0, 4).map((c) => c.code)).toEqual(['EUR', 'USD', 'CHF', 'GBP']);
    expect(getCurrencyByCode(DEFAULT_CURRENCY_CODE)?.code).toBe('EUR');
    expect(getCurrencyByCode('JPY')?.minorUnitDigits).toBe(0);
    expect(getCurrencyByCode('KRW')?.minorUnitDigits).toBe(0);
    expect(getCurrencyByCode('KWD')?.minorUnitDigits).toBe(3);
    expect(getCurrencyByCode('eur')?.code).toBe('EUR');
  });

  it('ranks exact code matches first and matches localized names', () => {
    const usdResults = searchCurrencies('usd', 'en');
    expect(usdResults[0]?.code).toBe('USD');

    const yenResults = searchCurrencies('yen', 'en');
    expect(yenResults.some((c) => c.code === 'JPY')).toBe(true);

    const francResults = searchCurrencies('franken', 'de');
    expect(francResults.some((c) => c.code === 'CHF')).toBe(true);

    expect(searchCurrencies('   ', 'en')).toHaveLength(CURRENCIES.length);
    expect(searchCurrencies('zzzz-nonexistent', 'en')).toEqual([]);
  });
});
