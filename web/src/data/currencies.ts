import type { SupportedLocale } from '../i18n';

export interface CurrencyInfo {
  readonly code: string;
  readonly name: string;
  readonly minorUnitDigits: 0 | 2 | 3;
  readonly common?: boolean;
}

export const DEFAULT_CURRENCY_CODE = 'EUR';

/**
 * Built-in active ISO-4217 currency table with official minor unit digits.
 * Common currencies appear first in recommended display order.
 */
export const CURRENCIES: readonly CurrencyInfo[] = [
  // Common currencies pinned at the top
  { code: 'EUR', name: 'Euro', minorUnitDigits: 2, common: true },
  { code: 'USD', name: 'US Dollar', minorUnitDigits: 2, common: true },
  { code: 'CHF', name: 'Swiss Franc', minorUnitDigits: 2, common: true },
  { code: 'GBP', name: 'British Pound', minorUnitDigits: 2, common: true },
  { code: 'JPY', name: 'Japanese Yen', minorUnitDigits: 0, common: true },
  { code: 'CAD', name: 'Canadian Dollar', minorUnitDigits: 2, common: true },
  { code: 'AUD', name: 'Australian Dollar', minorUnitDigits: 2, common: true },
  { code: 'PLN', name: 'Polish Zloty', minorUnitDigits: 2, common: true },
  { code: 'CZK', name: 'Czech Koruna', minorUnitDigits: 2, common: true },
  { code: 'SEK', name: 'Swedish Krona', minorUnitDigits: 2, common: true },
  { code: 'NOK', name: 'Norwegian Krone', minorUnitDigits: 2, common: true },
  { code: 'DKK', name: 'Danish Krone', minorUnitDigits: 2, common: true },

  // All other active ISO-4217 currencies (alphabetical by code)
  { code: 'AED', name: 'UAE Dirham', minorUnitDigits: 2 },
  { code: 'AFN', name: 'Afghan Afghani', minorUnitDigits: 2 },
  { code: 'ALL', name: 'Albanian Lek', minorUnitDigits: 2 },
  { code: 'AMD', name: 'Armenian Dram', minorUnitDigits: 2 },
  { code: 'AOA', name: 'Angolan Kwanza', minorUnitDigits: 2 },
  { code: 'ARS', name: 'Argentine Peso', minorUnitDigits: 2 },
  { code: 'AWG', name: 'Aruban Florin', minorUnitDigits: 2 },
  { code: 'AZN', name: 'Azerbaijani Manat', minorUnitDigits: 2 },
  { code: 'BAM', name: 'Bosnia-Herzegovina Convertible Mark', minorUnitDigits: 2 },
  { code: 'BBD', name: 'Barbadian Dollar', minorUnitDigits: 2 },
  { code: 'BDT', name: 'Bangladeshi Taka', minorUnitDigits: 2 },
  { code: 'BGN', name: 'Bulgarian Lev', minorUnitDigits: 2 },
  { code: 'BHD', name: 'Bahraini Dinar', minorUnitDigits: 3 },
  { code: 'BIF', name: 'Burundian Franc', minorUnitDigits: 0 },
  { code: 'BMD', name: 'Bermudan Dollar', minorUnitDigits: 2 },
  { code: 'BND', name: 'Brunei Dollar', minorUnitDigits: 2 },
  { code: 'BOB', name: 'Bolivian Boliviano', minorUnitDigits: 2 },
  { code: 'BRL', name: 'Brazilian Real', minorUnitDigits: 2 },
  { code: 'BSD', name: 'Bahamian Dollar', minorUnitDigits: 2 },
  { code: 'BTN', name: 'Bhutanese Ngultrum', minorUnitDigits: 2 },
  { code: 'BWP', name: 'Botswanan Pula', minorUnitDigits: 2 },
  { code: 'BYN', name: 'Belarusian Ruble', minorUnitDigits: 2 },
  { code: 'BZD', name: 'Belize Dollar', minorUnitDigits: 2 },
  { code: 'CDF', name: 'Congolese Franc', minorUnitDigits: 2 },
  { code: 'CLP', name: 'Chilean Peso', minorUnitDigits: 0 },
  { code: 'CNY', name: 'Chinese Yuan', minorUnitDigits: 2 },
  { code: 'COP', name: 'Colombian Peso', minorUnitDigits: 2 },
  { code: 'CRC', name: 'Costa Rican Colon', minorUnitDigits: 2 },
  { code: 'CUP', name: 'Cuban Peso', minorUnitDigits: 2 },
  { code: 'CVE', name: 'Cape Verdean Escudo', minorUnitDigits: 2 },
  { code: 'DJF', name: 'Djiboutian Franc', minorUnitDigits: 0 },
  { code: 'DOP', name: 'Dominican Peso', minorUnitDigits: 2 },
  { code: 'DZD', name: 'Algerian Dinar', minorUnitDigits: 2 },
  { code: 'EGP', name: 'Egyptian Pound', minorUnitDigits: 2 },
  { code: 'ERN', name: 'Eritrean Nakfa', minorUnitDigits: 2 },
  { code: 'ETB', name: 'Ethiopian Birr', minorUnitDigits: 2 },
  { code: 'FJD', name: 'Fijian Dollar', minorUnitDigits: 2 },
  { code: 'FKP', name: 'Falkland Islands Pound', minorUnitDigits: 2 },
  { code: 'GEL', name: 'Georgian Lari', minorUnitDigits: 2 },
  { code: 'GHS', name: 'Ghanaian Cedi', minorUnitDigits: 2 },
  { code: 'GIP', name: 'Gibraltar Pound', minorUnitDigits: 2 },
  { code: 'GMD', name: 'Gambian Dalasi', minorUnitDigits: 2 },
  { code: 'GNF', name: 'Guinean Franc', minorUnitDigits: 0 },
  { code: 'GTQ', name: 'Guatemalan Quetzal', minorUnitDigits: 2 },
  { code: 'GYD', name: 'Guyanaese Dollar', minorUnitDigits: 2 },
  { code: 'HKD', name: 'Hong Kong Dollar', minorUnitDigits: 2 },
  { code: 'HNL', name: 'Honduran Lempira', minorUnitDigits: 2 },
  { code: 'HTG', name: 'Haitian Gourde', minorUnitDigits: 2 },
  { code: 'HUF', name: 'Hungarian Forint', minorUnitDigits: 2 },
  { code: 'IDR', name: 'Indonesian Rupiah', minorUnitDigits: 2 },
  { code: 'ILS', name: 'Israeli New Shekel', minorUnitDigits: 2 },
  { code: 'INR', name: 'Indian Rupee', minorUnitDigits: 2 },
  { code: 'IQD', name: 'Iraqi Dinar', minorUnitDigits: 3 },
  { code: 'IRR', name: 'Iranian Rial', minorUnitDigits: 2 },
  { code: 'ISK', name: 'Icelandic Krona', minorUnitDigits: 0 },
  { code: 'JMD', name: 'Jamaican Dollar', minorUnitDigits: 2 },
  { code: 'JOD', name: 'Jordanian Dinar', minorUnitDigits: 3 },
  { code: 'KES', name: 'Kenyan Shilling', minorUnitDigits: 2 },
  { code: 'KGS', name: 'Kyrgystani Som', minorUnitDigits: 2 },
  { code: 'KHR', name: 'Cambodian Riel', minorUnitDigits: 2 },
  { code: 'KMF', name: 'Comorian Franc', minorUnitDigits: 0 },
  { code: 'KRW', name: 'South Korean Won', minorUnitDigits: 0 },
  { code: 'KWD', name: 'Kuwaiti Dinar', minorUnitDigits: 3 },
  { code: 'KYD', name: 'Cayman Islands Dollar', minorUnitDigits: 2 },
  { code: 'KZT', name: 'Kazakhstani Tenge', minorUnitDigits: 2 },
  { code: 'LAK', name: 'Laotian Kip', minorUnitDigits: 2 },
  { code: 'LBP', name: 'Lebanese Pound', minorUnitDigits: 2 },
  { code: 'LKR', name: 'Sri Lankan Rupee', minorUnitDigits: 2 },
  { code: 'LRD', name: 'Liberian Dollar', minorUnitDigits: 2 },
  { code: 'LSL', name: 'Lesotho Loti', minorUnitDigits: 2 },
  { code: 'LYD', name: 'Libyan Dinar', minorUnitDigits: 3 },
  { code: 'MAD', name: 'Moroccan Dirham', minorUnitDigits: 2 },
  { code: 'MDL', name: 'Moldovan Leu', minorUnitDigits: 2 },
  { code: 'MGA', name: 'Malagasy Ariary', minorUnitDigits: 2 },
  { code: 'MKD', name: 'Macedonian Denar', minorUnitDigits: 2 },
  { code: 'MMK', name: 'Myanmar Kyat', minorUnitDigits: 2 },
  { code: 'MNT', name: 'Mongolian Tugrik', minorUnitDigits: 2 },
  { code: 'MOP', name: 'Macanese Pataca', minorUnitDigits: 2 },
  { code: 'MRU', name: 'Mauritanian Ouguiya', minorUnitDigits: 2 },
  { code: 'MUR', name: 'Mauritian Rupee', minorUnitDigits: 2 },
  { code: 'MVR', name: 'Maldivian Rufiyaa', minorUnitDigits: 2 },
  { code: 'MWK', name: 'Malawian Kwacha', minorUnitDigits: 2 },
  { code: 'MXN', name: 'Mexican Peso', minorUnitDigits: 2 },
  { code: 'MYR', name: 'Malaysian Ringgit', minorUnitDigits: 2 },
  { code: 'MZN', name: 'Mozambican Metical', minorUnitDigits: 2 },
  { code: 'NAD', name: 'Namibian Dollar', minorUnitDigits: 2 },
  { code: 'NGN', name: 'Nigerian Naira', minorUnitDigits: 2 },
  { code: 'NIO', name: 'Nicaraguan Cordoba', minorUnitDigits: 2 },
  { code: 'NPR', name: 'Nepalese Rupee', minorUnitDigits: 2 },
  { code: 'NZD', name: 'New Zealand Dollar', minorUnitDigits: 2 },
  { code: 'OMR', name: 'Omani Rial', minorUnitDigits: 3 },
  { code: 'PAB', name: 'Panamanian Balboa', minorUnitDigits: 2 },
  { code: 'PEN', name: 'Peruvian Sol', minorUnitDigits: 2 },
  { code: 'PGK', name: 'Papua New Guinean Kina', minorUnitDigits: 2 },
  { code: 'PHP', name: 'Philippine Peso', minorUnitDigits: 2 },
  { code: 'PKR', name: 'Pakistani Rupee', minorUnitDigits: 2 },
  { code: 'PYG', name: 'Paraguayan Guarani', minorUnitDigits: 0 },
  { code: 'QAR', name: 'Qatari Rial', minorUnitDigits: 2 },
  { code: 'RON', name: 'Romanian Leu', minorUnitDigits: 2 },
  { code: 'RSD', name: 'Serbian Dinar', minorUnitDigits: 2 },
  { code: 'RUB', name: 'Russian Ruble', minorUnitDigits: 2 },
  { code: 'RWF', name: 'Rwandan Franc', minorUnitDigits: 0 },
  { code: 'SAR', name: 'Saudi Riyal', minorUnitDigits: 2 },
  { code: 'SBD', name: 'Solomon Islands Dollar', minorUnitDigits: 2 },
  { code: 'SCR', name: 'Seychellois Rupee', minorUnitDigits: 2 },
  { code: 'SDG', name: 'Sudanese Pound', minorUnitDigits: 2 },
  { code: 'SGD', name: 'Singapore Dollar', minorUnitDigits: 2 },
  { code: 'SHP', name: 'Saint Helena Pound', minorUnitDigits: 2 },
  { code: 'SLE', name: 'Sierra Leonean Leone', minorUnitDigits: 2 },
  { code: 'SOS', name: 'Somali Shilling', minorUnitDigits: 2 },
  { code: 'SRD', name: 'Surinamese Dollar', minorUnitDigits: 2 },
  { code: 'SSP', name: 'South Sudanese Pound', minorUnitDigits: 2 },
  { code: 'STN', name: 'Sao Tome and Principe Dobra', minorUnitDigits: 2 },
  { code: 'SYP', name: 'Syrian Pound', minorUnitDigits: 2 },
  { code: 'SZL', name: 'Swazi Lilangeni', minorUnitDigits: 2 },
  { code: 'THB', name: 'Thai Baht', minorUnitDigits: 2 },
  { code: 'TJS', name: 'Tajikistani Somoni', minorUnitDigits: 2 },
  { code: 'TMT', name: 'Turkmenistani Manat', minorUnitDigits: 2 },
  { code: 'TND', name: 'Tunisian Dinar', minorUnitDigits: 3 },
  { code: 'TOP', name: 'Tongan Paanga', minorUnitDigits: 2 },
  { code: 'TRY', name: 'Turkish Lira', minorUnitDigits: 2 },
  { code: 'TTD', name: 'Trinidad and Tobago Dollar', minorUnitDigits: 2 },
  { code: 'TWD', name: 'New Taiwan Dollar', minorUnitDigits: 2 },
  { code: 'TZS', name: 'Tanzanian Shilling', minorUnitDigits: 2 },
  { code: 'UAH', name: 'Ukrainian Hryvnia', minorUnitDigits: 2 },
  { code: 'UGX', name: 'Ugandan Shilling', minorUnitDigits: 0 },
  { code: 'UYU', name: 'Uruguayan Peso', minorUnitDigits: 2 },
  { code: 'UZS', name: 'Uzbekistani Som', minorUnitDigits: 2 },
  { code: 'VES', name: 'Venezuelan Bolivar', minorUnitDigits: 2 },
  { code: 'VND', name: 'Vietnamese Dong', minorUnitDigits: 0 },
  { code: 'VUV', name: 'Vanuatu Vatu', minorUnitDigits: 0 },
  { code: 'WST', name: 'Samoan Tala', minorUnitDigits: 2 },
  { code: 'XAF', name: 'Central African CFA Franc', minorUnitDigits: 0 },
  { code: 'XCD', name: 'East Caribbean Dollar', minorUnitDigits: 2 },
  { code: 'XOF', name: 'West African CFA Franc', minorUnitDigits: 0 },
  { code: 'XPF', name: 'CFP Franc', minorUnitDigits: 0 },
  { code: 'YER', name: 'Yemeni Rial', minorUnitDigits: 2 },
  { code: 'ZAR', name: 'South African Rand', minorUnitDigits: 2 },
  { code: 'ZMW', name: 'Zambian Kwacha', minorUnitDigits: 2 },
];

export const COMMON_CURRENCIES: readonly CurrencyInfo[] = CURRENCIES.filter(
  (item) => item.common === true,
);

export const OTHER_CURRENCIES: readonly CurrencyInfo[] = CURRENCIES.filter(
  (item) => item.common !== true,
);

const CURRENCY_BY_CODE = new Map<string, CurrencyInfo>(CURRENCIES.map((item) => [item.code, item]));

const displayNamesCache = new Map<SupportedLocale, Intl.DisplayNames | null>();

function getCurrencyDisplayNames(locale: SupportedLocale): Intl.DisplayNames | null {
  const cached = displayNamesCache.get(locale);
  if (cached !== undefined) {
    return cached;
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

export function getCurrencyByCode(code: string): CurrencyInfo | undefined {
  return CURRENCY_BY_CODE.get(code.toUpperCase());
}

/**
 * Returns the localized currency name via Intl.DisplayNames with fallback
 * to the built-in English name.
 */
export function getLocalizedCurrencyName(code: string, locale: SupportedLocale): string {
  const upper = code.toUpperCase();
  const entry = CURRENCY_BY_CODE.get(upper);
  const displayNames = getCurrencyDisplayNames(locale);
  if (displayNames) {
    try {
      const resolved = displayNames.of(upper);
      if (resolved && resolved !== upper) {
        return resolved;
      }
    } catch {
      // Fall back to static name below.
    }
  }
  return entry?.name ?? upper;
}

/**
 * Filters currencies by ISO-4217 code, English name, or localized name.
 * Ranks exact code matches first, then code prefix, then name matches.
 */
export function searchCurrencies(query: string, locale: SupportedLocale): CurrencyInfo[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [...CURRENCIES];
  }

  const scored: Array<{ readonly item: CurrencyInfo; readonly rank: number }> = [];

  for (const item of CURRENCIES) {
    const codeLower = item.code.toLowerCase();
    const englishLower = item.name.toLowerCase();
    const localizedLower = getLocalizedCurrencyName(item.code, locale).toLowerCase();

    let rank = -1;
    if (codeLower === normalized) {
      rank = 0;
    } else if (codeLower.startsWith(normalized)) {
      rank = 1;
    } else if (localizedLower.startsWith(normalized) || englishLower.startsWith(normalized)) {
      rank = 2;
    } else if (
      codeLower.includes(normalized) ||
      localizedLower.includes(normalized) ||
      englishLower.includes(normalized)
    ) {
      rank = 3;
    }

    if (rank !== -1) {
      scored.push({ item, rank });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    const aCommon = a.item.common ? 0 : 1;
    const bCommon = b.item.common ? 0 : 1;
    if (aCommon !== bCommon) {
      return aCommon - bCommon;
    }
    return a.item.code < b.item.code ? -1 : a.item.code > b.item.code ? 1 : 0;
  });

  return scored.map((entry) => entry.item);
}
