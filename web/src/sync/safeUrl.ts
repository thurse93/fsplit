export const MAX_EXTERNAL_URL_LENGTH = 2048;

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return /\s/.test(value);
}

/**
 * Validates that an external URL uses strictly http: or https:, has a non-empty host,
 * stays within 2048 characters, and contains no embedded whitespace or control characters.
 */
export function parseSafeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_EXTERNAL_URL_LENGTH ||
    hasControlOrWhitespace(trimmed)
  ) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.hostname.length === 0) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}
