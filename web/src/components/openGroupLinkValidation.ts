import { parseGroupFragment } from '../crypto/link';

export type OpenGroupLinkError =
  | { readonly code: 'empty' }
  | { readonly code: 'invalid_url' }
  | {
      readonly code: 'origin_mismatch';
      readonly linkOrigin: string;
      readonly expectedOrigin: string;
    }
  | { readonly code: 'missing_key' }
  | { readonly code: 'unsupported_version'; readonly version: number }
  | { readonly code: 'invalid_key' };

export type OpenGroupLinkValidationResult =
  { readonly ok: true; readonly secret: string } | ({ readonly ok: false } & OpenGroupLinkError);

/**
 * Validates a pasted full group link (https://<host>/#v1.<secret>) against the
 * current instance origin and v1 secret syntax. Bare fragments are rejected.
 */
export function parseAndValidateGroupLink(
  rawInput: string,
  expectedOrigin: string,
): OpenGroupLinkValidationResult {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: 'empty' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return { ok: false, code: 'invalid_url' };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, code: 'invalid_url' };
  }

  const normalizedExpectedOrigin = new URL(expectedOrigin).origin;
  if (parsedUrl.origin !== normalizedExpectedOrigin) {
    return {
      ok: false,
      code: 'origin_mismatch',
      linkOrigin: parsedUrl.origin,
      expectedOrigin: normalizedExpectedOrigin,
    };
  }

  const parsedFragment = parseGroupFragment(parsedUrl.hash);
  switch (parsedFragment.status) {
    case 'empty':
      return { ok: false, code: 'missing_key' };
    case 'unsupported_version':
      return {
        ok: false,
        code: 'unsupported_version',
        version: parsedFragment.version,
      };
    case 'invalid':
      return { ok: false, code: 'invalid_key' };
    case 'valid':
      return { ok: true, secret: parsedFragment.secret };
  }
}
