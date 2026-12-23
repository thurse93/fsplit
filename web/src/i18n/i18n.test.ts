import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  formatLocalDate,
  formatMoney,
  getLocaleDirection,
  isSupportedLocale,
  resolveInitialLocale,
  translate,
} from './core';
import { de } from './de';
import { en, type MessageKey } from './en';

describe('i18n core', () => {
  it('detects supported locales and falls back to English', () => {
    expect(isSupportedLocale('en')).toBe(true);
    expect(isSupportedLocale('de')).toBe(true);
    expect(isSupportedLocale('fr')).toBe(false);
    expect(isSupportedLocale(undefined)).toBe(false);

    expect(resolveInitialLocale('de', ['en-US'])).toBe('de');
    expect(resolveInitialLocale('en', ['de-DE'])).toBe('en');
    expect(resolveInitialLocale('fr', ['de-AT'])).toBe('de');
    expect(resolveInitialLocale(undefined, ['fr-FR', 'de-CH'])).toBe('de');
    expect(resolveInitialLocale(undefined, ['fr-FR', 'es-ES'])).toBe(DEFAULT_LOCALE);
    expect(resolveInitialLocale(undefined, [])).toBe(DEFAULT_LOCALE);
  });

  it('returns text direction metadata prepared for future RTL locales', () => {
    expect(getLocaleDirection('en')).toBe('ltr');
    expect(getLocaleDirection('de')).toBe('ltr');
  });

  it('keeps identical message keys and interpolation placeholders across en and de', () => {
    const enKeys = Object.keys(en).sort();
    const deKeys = Object.keys(de).sort();
    expect(deKeys).toEqual(enKeys);

    const extractPlaceholders = (text: string) =>
      Array.from(text.matchAll(/\{\{(\w+)\}\}/g), (m) => m[1]).sort();

    for (const key of enKeys as MessageKey[]) {
      expect(extractPlaceholders(de[key])).toEqual(extractPlaceholders(en[key]));
    }
  });

  it('interpolates parameters cleanly', () => {
    expect(translate('en', 'linkStatus.unsupportedVersionBody', { version: 2 })).toContain('v2');
    expect(translate('de', 'linkStatus.unsupportedVersionBody', { version: 3 })).toContain('v3');
  });

  it('formats minor-unit monetary amounts according to locale and minorUnitDigits', () => {
    const eurDe = formatMoney(2275, 'EUR', 2, 'de');
    expect(eurDe).toContain('22,75');
    expect(eurDe).toContain('€');

    const jpyEn = formatMoney(1500, 'JPY', 0, 'en');
    expect(jpyEn).toContain('1,500');
    expect(jpyEn).not.toContain('.');

    const kwdEn = formatMoney(12345, 'KWD', 3, 'en');
    expect(kwdEn).toContain('12.345');

    const signedPos = formatMoney(500, 'EUR', 2, 'en', { showSign: true });
    expect(signedPos).toContain('+');

    const zeroNormalized = formatMoney(-0, 'EUR', 2, 'en', { showSign: true });
    expect(zeroNormalized).not.toContain('-');
    expect(zeroNormalized).not.toContain('+');
  });

  it('formats YYYY-MM-DD local dates without UTC shift and rejects invalid dates', () => {
    const formattedEn = formatLocalDate('2026-08-05', 'en');
    expect(formattedEn).toContain('2026');
    expect(formattedEn).toContain('5');

    const formattedDe = formatLocalDate('2026-08-05', 'de');
    expect(formattedDe).toContain('2026');
    expect(formattedDe).toContain('5');

    expect(formatLocalDate('2026-02-31', 'en')).toBe('2026-02-31');
    expect(formatLocalDate('not-a-date', 'en')).toBe('not-a-date');
  });
});
