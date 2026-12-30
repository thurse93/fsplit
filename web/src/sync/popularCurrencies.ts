const ISO_CURRENCY_CODE_RE = /^[A-Z]{3}$/;

export const MAX_POPULAR_CURRENCIES = 50;

/**
 * Normalizes, validates (`^[A-Z]{3}$`), and deduplicates an untrusted list of
 * popular ISO-4217 currency codes. Returns `undefined` when empty or invalid.
 */
export function normalizePopularCurrencyCodes(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const code = item.trim().toUpperCase();
    if (!ISO_CURRENCY_CODE_RE.test(code) || seen.has(code)) {
      continue;
    }
    seen.add(code);
    result.push(code);
    if (result.length >= MAX_POPULAR_CURRENCIES) {
      break;
    }
  }

  return result.length > 0 ? result : undefined;
}

/**
 * Parses a JSON-serialized popular currency list from `appState`.
 * Returns `undefined` on missing, malformed, or empty entries.
 */
export function parseStoredPopularCurrencies(
  raw: string | undefined,
): readonly string[] | undefined {
  if (!raw) {
    return undefined;
  }

  try {
    return normalizePopularCurrencyCodes(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

/**
 * Serializes a normalized list of ISO-4217 currency codes for `appState`.
 */
export function serializePopularCurrencies(codes: readonly string[]): string {
  return JSON.stringify(codes);
}

/**
 * Compares two optional currency code lists by value and order.
 */
export function areCurrencyListsEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
