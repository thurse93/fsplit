import { describe, expect, it } from 'vitest';
import { isValidCurrencyCode, isValidIsoDate, MAX_ACTIVE_PARTICIPANTS } from './index';

describe('validation helpers', () => {
  it('exposes the protocol active participant limit of 32', () => {
    expect(MAX_ACTIVE_PARTICIPANTS).toBe(32);
  });

  it('validates ISO calendar dates and ISO-4217 currency codes strictly', () => {
    expect(isValidIsoDate('2026-08-02')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026/08/02')).toBe(false);

    expect(isValidCurrencyCode('EUR')).toBe(true);
    expect(isValidCurrencyCode('JPY')).toBe(true);
    expect(isValidCurrencyCode('eur')).toBe(false);
    expect(isValidCurrencyCode('EURO')).toBe(false);
  });
});
