import { MAX_MINOR_UNIT_DIGITS, MIN_MINOR_UNIT_DIGITS } from '../domain/types';
import type { SupportedLocale } from '../i18n';

export interface CurrencyOption {
  readonly code: string;
  readonly name: string;
  readonly popular: boolean;
}

export interface PartitionedCurrencies {
  readonly popular: readonly CurrencyOption[];
  readonly other: readonly CurrencyOption[];
}

export const DEFAULT_CURRENCY_CODE = 'USD';

/**
 * Default priority list for common currencies and minimal fallback when
 * `Intl.supportedValuesOf('currency')` is unavailable.
 */
export const DEFAULT_POPULAR_CURRENCY_CODES: readonly string[] = [
  'USD',
  'EUR',
  'GBP',
  'CHF',
  'JPY',
  'CAD',
  'AUD',
  'PLN',
  'CZK',
  'SEK',
  'NOK',
  'DKK',
];

const DEFAULT_MINOR_UNIT_DIGITS = 2;
const ISO_CURRENCY_CODE_RE = /^[A-Z]{3}$/;

/**
 * Non-circulating ISO-4217 fund, bond, unit-of-account, precious-metal, and
 * test codes excluded from the picker while keeping circulating regional
 * currencies (e.g. XAF, XCD, XOF, XPF).
 */
const EXCLUDED_CURRENCY_CODES = new Set<string>([
  'BOV',
  'CHE',
  'CHW',
  'CLF',
  'COU',
  'MXV',
  'USN',
  'USS',
  'UYI',
  'UYW',
  'XAG',
  'XAU',
  'XBA',
  'XBB',
  'XBC',
  'XBD',
  'XDR',
  'XPD',
  'XPT',
  'XSU',
  'XTS',
  'XUA',
  'XXX',
]);

interface CurrencyCatalogEntry {
  readonly code: string;
  readonly codeLower: string;
  readonly name: string;
  readonly nameLower: string;
  readonly englishNameLower: string;
}

type IntlWithSupportedValues = typeof Intl & {
  readonly supportedValuesOf?: (key: 'currency') => string[];
};

let supportedCodesCache: readonly string[] | null = null;
let supportedCodeSetCache: ReadonlySet<string> | null = null;
const displayNamesCache = new Map<string, Intl.DisplayNames | null>();
const minorUnitDigitsCache = new Map<string, number>();
const catalogCache = new Map<SupportedLocale, readonly CurrencyCatalogEntry[]>();

function normalizeCurrencyCode(code: string): string {
  return code.trim().toUpperCase();
}

function loadSupportedCurrencyCodes(): readonly string[] {
  const seen = new Set<string>();
  const supportedValuesOf = (Intl as IntlWithSupportedValues).supportedValuesOf;

  if (typeof supportedValuesOf === 'function') {
    try {
      const rawCodes = supportedValuesOf.call(Intl, 'currency');
      for (const raw of rawCodes) {
        const code = normalizeCurrencyCode(raw);
        if (ISO_CURRENCY_CODE_RE.test(code) && !EXCLUDED_CURRENCY_CODES.has(code)) {
          seen.add(code);
        }
      }
    } catch {
      // Fall back to the built-in default currency codes below.
    }
  }

  if (seen.size === 0) {
    for (const code of DEFAULT_POPULAR_CURRENCY_CODES) {
      seen.add(code);
    }
  }

  return Array.from(seen).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function getSupportedCurrencyCodeSet(): ReadonlySet<string> {
  if (!supportedCodeSetCache) {
    supportedCodesCache = loadSupportedCurrencyCodes();
    supportedCodeSetCache = new Set(supportedCodesCache);
  }
  return supportedCodeSetCache;
}

/**
 * Returns all supported active ISO-4217 currency codes sorted alphabetically.
 * Backed by `Intl.supportedValuesOf('currency')` with a built-in fallback list.
 */
export function getSupportedCurrencyCodes(): readonly string[] {
  if (!supportedCodesCache) {
    supportedCodesCache = loadSupportedCurrencyCodes();
    supportedCodeSetCache = new Set(supportedCodesCache);
  }
  return supportedCodesCache;
}

/**
 * Checks whether a currency code is present in the supported ISO-4217 set.
 */
export function isSupportedCurrencyCode(code: string): boolean {
  return getSupportedCurrencyCodeSet().has(normalizeCurrencyCode(code));
}

/**
 * Normalizes, deduplicates, and filters popular currency codes against the
 * browser's supported ISO-4217 codes while preserving the configured order.
 * Passing `undefined` uses the built-in default priority list; passing an
 * explicit empty array disables pinning.
 */
export function resolvePopularCurrencyCodes(popularCodes?: readonly string[]): readonly string[] {
  const source = popularCodes === undefined ? DEFAULT_POPULAR_CURRENCY_CODES : popularCodes;
  const supported = getSupportedCurrencyCodeSet();
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of source) {
    const code = normalizeCurrencyCode(raw);
    if (!seen.has(code) && supported.has(code)) {
      seen.add(code);
      result.push(code);
    }
  }

  return result;
}

/**
 * Returns the default preselected currency code: the first valid entry in
 * `popularCodes` (or the built-in defaults if omitted), falling back to EUR.
 */
export function getDefaultCurrencyCode(popularCodes?: readonly string[]): string {
  const firstPopular = resolvePopularCurrencyCodes(popularCodes)[0];
  if (firstPopular) {
    return firstPopular;
  }

  const supported = getSupportedCurrencyCodeSet();
  if (supported.has(DEFAULT_CURRENCY_CODE)) {
    return DEFAULT_CURRENCY_CODE;
  }

  return getSupportedCurrencyCodes()[0] ?? DEFAULT_CURRENCY_CODE;
}

function getCurrencyDisplayNames(locale: string): Intl.DisplayNames | null {
  const cached = displayNamesCache.get(locale);
  if (cached !== undefined) {
    return cached;
  }

  if (typeof Intl.DisplayNames !== 'function') {
    displayNamesCache.set(locale, null);
    return null;
  }

  try {
    const instance = new Intl.DisplayNames([locale], { type: 'currency' });
    displayNamesCache.set(locale, instance);
    return instance;
  } catch {
    displayNamesCache.set(locale, null);
    return null;
  }
}

function resolveDisplayName(code: string, locale: string): string | null {
  const displayNames = getCurrencyDisplayNames(locale);
  if (!displayNames) {
    return null;
  }

  try {
    const resolved = displayNames.of(code);
    if (resolved && resolved !== code) {
      return resolved;
    }
  } catch {
    // Ignore unsupported code or runtime errors and let callers fall back.
  }

  return null;
}

/**
 * Returns the localized currency name via `Intl.DisplayNames`, falling back
 * to English and finally the uppercase ISO-4217 code itself.
 */
export function getLocalizedCurrencyName(code: string, locale: SupportedLocale): string {
  const upper = normalizeCurrencyCode(code);
  if (!upper) {
    return '';
  }

  const localized = resolveDisplayName(upper, locale);
  if (localized) {
    return localized;
  }

  if (locale !== 'en') {
    const english = resolveDisplayName(upper, 'en');
    if (english) {
      return english;
    }
  }

  return upper;
}

/**
 * Lazily resolves ISO-4217 minor unit digits (0..4) for a currency code using
 * `Intl.NumberFormat`, caching the result and falling back to 2 on errors.
 */
export function getCurrencyMinorUnitDigits(code: string): number {
  const upper = normalizeCurrencyCode(code);
  if (!ISO_CURRENCY_CODE_RE.test(upper)) {
    return DEFAULT_MINOR_UNIT_DIGITS;
  }

  const cached = minorUnitDigitsCache.get(upper);
  if (cached !== undefined) {
    return cached;
  }

  let digits = DEFAULT_MINOR_UNIT_DIGITS;
  try {
    const resolved = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: upper,
    }).resolvedOptions().maximumFractionDigits;

    if (typeof resolved === 'number' && Number.isInteger(resolved)) {
      digits = Math.max(MIN_MINOR_UNIT_DIGITS, Math.min(MAX_MINOR_UNIT_DIGITS, resolved));
    }
  } catch {
    digits = DEFAULT_MINOR_UNIT_DIGITS;
  }

  minorUnitDigitsCache.set(upper, digits);
  return digits;
}

function getLocalizedCatalog(locale: SupportedLocale): readonly CurrencyCatalogEntry[] {
  const cached = catalogCache.get(locale);
  if (cached) {
    return cached;
  }

  const entries: CurrencyCatalogEntry[] = getSupportedCurrencyCodes().map((code) => {
    const name = getLocalizedCurrencyName(code, locale);
    const englishName = locale === 'en' ? name : (resolveDisplayName(code, 'en') ?? name);
    return {
      code,
      codeLower: code.toLowerCase(),
      name,
      nameLower: name.toLowerCase(),
      englishNameLower: englishName.toLowerCase(),
    };
  });

  catalogCache.set(locale, entries);
  return entries;
}

/**
 * Returns currencies split into popular entries (preserving configured order)
 * and remaining supported currencies sorted alphabetically by ISO code.
 */
export function getPartitionedCurrencies(
  locale: SupportedLocale,
  popularCodes?: readonly string[],
): PartitionedCurrencies {
  const catalog = getLocalizedCatalog(locale);
  const resolvedPopular = resolvePopularCurrencyCodes(popularCodes);
  const popularIndex = new Map<string, number>(resolvedPopular.map((code, index) => [code, index]));

  const popularSlots: Array<CurrencyOption | undefined> = new Array(resolvedPopular.length);
  const other: CurrencyOption[] = [];

  for (const entry of catalog) {
    const idx = popularIndex.get(entry.code);
    if (idx !== undefined) {
      popularSlots[idx] = { code: entry.code, name: entry.name, popular: true };
    } else {
      other.push({ code: entry.code, name: entry.name, popular: false });
    }
  }

  const popular = popularSlots.filter((item): item is CurrencyOption => item !== undefined);
  return { popular, other };
}

/**
 * Filters supported currencies by ISO-4217 code, localized name, or English name.
 * Ranks exact code matches first, then code prefix, name prefix, and substring
 * matches. Ties prefer popular currencies in their configured order, then code A-Z.
 */
export function searchCurrencies(
  query: string,
  locale: SupportedLocale,
  popularCodes?: readonly string[],
): CurrencyOption[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    const { popular, other } = getPartitionedCurrencies(locale, popularCodes);
    return [...popular, ...other];
  }

  const catalog = getLocalizedCatalog(locale);
  const resolvedPopular = resolvePopularCurrencyCodes(popularCodes);
  const popularRank = new Map<string, number>(resolvedPopular.map((code, index) => [code, index]));

  const scored: Array<{
    readonly option: CurrencyOption;
    readonly matchRank: number;
    readonly popularOrder: number;
  }> = [];

  for (const entry of catalog) {
    let matchRank = -1;
    if (entry.codeLower === normalized) {
      matchRank = 0;
    } else if (entry.codeLower.startsWith(normalized)) {
      matchRank = 1;
    } else if (
      entry.nameLower.startsWith(normalized) ||
      entry.englishNameLower.startsWith(normalized)
    ) {
      matchRank = 2;
    } else if (
      entry.codeLower.includes(normalized) ||
      entry.nameLower.includes(normalized) ||
      entry.englishNameLower.includes(normalized)
    ) {
      matchRank = 3;
    }

    if (matchRank !== -1) {
      const popIdx = popularRank.get(entry.code);
      scored.push({
        option: {
          code: entry.code,
          name: entry.name,
          popular: popIdx !== undefined,
        },
        matchRank,
        popularOrder: popIdx ?? Number.MAX_SAFE_INTEGER,
      });
    }
  }

  scored.sort((a, b) => {
    if (a.matchRank !== b.matchRank) {
      return a.matchRank - b.matchRank;
    }
    if (a.popularOrder !== b.popularOrder) {
      return a.popularOrder - b.popularOrder;
    }
    return a.option.code < b.option.code ? -1 : a.option.code > b.option.code ? 1 : 0;
  });

  return scored.map((item) => item.option);
}

/**
 * Clears internal Intl lookup caches. Intended for unit tests that stub `Intl` APIs.
 */
export function resetCurrencyCachesForTesting(): void {
  supportedCodesCache = null;
  supportedCodeSetCache = null;
  displayNamesCache.clear();
  minorUnitDigitsCache.clear();
  catalogCache.clear();
}
