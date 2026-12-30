import { de } from './de';
import { en, type MessageKey, type Messages } from './en';

export type SupportedLocale = 'en' | 'de';
export type LocaleDirection = 'ltr' | 'rtl';

export interface LocaleOption {
  readonly code: SupportedLocale;
  readonly nativeName: string;
  readonly dir: LocaleDirection;
}

export const DEFAULT_LOCALE: SupportedLocale = 'en';

export const SUPPORTED_LOCALES: readonly LocaleOption[] = [
  { code: 'en', nativeName: 'English', dir: 'ltr' },
  { code: 'de', nativeName: 'Deutsch', dir: 'ltr' },
];

const DICTIONARIES: Record<SupportedLocale, Messages> = {
  en,
  de,
};

export type TranslationParams = Record<string, string | number>;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return value === 'en' || value === 'de';
}

export function getLocaleDirection(locale: SupportedLocale): LocaleDirection {
  const match = SUPPORTED_LOCALES.find((item) => item.code === locale);
  return match?.dir ?? 'ltr';
}

/**
 * Resolves the active locale with priority:
 * 1. Valid persisted locale from IndexedDB appState
 * 2. First matching browser language subtag (e.g. "de-DE" -> "de")
 * 3. Default locale ("en")
 */
export function resolveInitialLocale(
  storedLocale?: string,
  browserLanguages?: readonly string[],
): SupportedLocale {
  if (isSupportedLocale(storedLocale)) {
    return storedLocale;
  }

  if (browserLanguages) {
    for (const rawLang of browserLanguages) {
      const normalized = rawLang.trim().toLowerCase();
      if (!normalized) continue;
      const baseSubtag = normalized.split('-')[0];
      if (isSupportedLocale(baseSubtag)) {
        return baseSubtag;
      }
    }
  }

  return DEFAULT_LOCALE;
}

/**
 * Resolves a message key for the given locale and interpolates `{{param}}` tokens.
 */
export function translate(
  locale: SupportedLocale,
  key: MessageKey,
  params?: TranslationParams,
): string {
  const template = DICTIONARIES[locale][key];
  if (!params) {
    return template;
  }

  return template.replace(/\{\{(\w+)\}\}/g, (fullMatch, token: string) => {
    const value = params[token];
    return value !== undefined ? String(value) : fullMatch;
  });
}

export interface FormatMoneyOptions {
  readonly showSign?: boolean;
}

/**
 * Formats integer minor-unit amounts using Intl.NumberFormat with the group's
 * fixed currencyCode and minorUnitDigits. Falls back gracefully for exotic codes.
 */
export function formatMoney(
  amountMinorUnits: number,
  currencyCode: string,
  minorUnitDigits: number,
  locale: SupportedLocale,
  options: FormatMoneyOptions = {},
): string {
  const digits = Math.max(0, Math.min(4, Math.trunc(minorUnitDigits)));
  const divisor = 10 ** digits;
  // Normalize -0 to 0 so zero balances never display a stray minus sign.
  const majorValue = amountMinorUnits === 0 ? 0 : amountMinorUnits / divisor;
  const signDisplay = options.showSign ? 'exceptZero' : 'auto';

  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      signDisplay,
    }).format(majorValue);
  } catch {
    const formattedNumber = new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      signDisplay,
    }).format(majorValue);
    return `${formattedNumber} ${currencyCode}`;
  }
}

const ISO_LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Formats a calendar date string ("YYYY-MM-DD") using Intl.DateTimeFormat
 * in local time without UTC day-shift artifacts.
 */
export function formatLocalDate(isoDate: string, locale: SupportedLocale): string {
  const match = ISO_LOCAL_DATE_RE.exec(isoDate);
  if (!match || !match[1] || !match[2] || !match[3]) {
    return isoDate;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localDate = new Date(year, month - 1, day);

  // Reject impossible calendar dates like 2026-02-31.
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day
  ) {
    return isoDate;
  }

  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(localDate);
}
