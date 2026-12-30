import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo } from 'preact/hooks';
import {
  formatLocalDate,
  formatMoney,
  getLocaleDirection,
  translate,
  type FormatMoneyOptions,
  type LocaleDirection,
  type SupportedLocale,
  type TranslationParams,
} from './core';
import type { MessageKey } from './en';

export interface I18nContextValue {
  readonly locale: SupportedLocale;
  readonly dir: LocaleDirection;
  readonly setLocale: (next: SupportedLocale) => void;
  readonly t: (key: MessageKey, params?: TranslationParams) => string;
  readonly formatMoney: (
    amountMinorUnits: number,
    currencyCode: string,
    minorUnitDigits: number,
    options?: FormatMoneyOptions,
  ) => string;
  readonly formatDate: (isoDate: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  readonly locale: SupportedLocale;
  readonly onLocaleChange: (next: SupportedLocale) => void;
  readonly children: ComponentChildren;
}

export function I18nProvider({ locale, onLocaleChange, children }: I18nProviderProps) {
  const dir = getLocaleDirection(locale);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
  }, [locale, dir]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      dir,
      setLocale: onLocaleChange,
      t: (key, params) => translate(locale, key, params),
      formatMoney: (amountMinorUnits, currencyCode, minorUnitDigits, options) =>
        formatMoney(amountMinorUnits, currencyCode, minorUnitDigits, locale, options),
      formatDate: (isoDate) => formatLocalDate(isoDate, locale),
    }),
    [locale, dir, onLocaleChange],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider.');
  }
  return ctx;
}
