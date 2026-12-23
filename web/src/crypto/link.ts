import { decodeBase64Url, encodeBase64Url } from './base64url';
import { CryptoError } from './errors';

export const PROTOCOL_VERSION = 1 as const;
export const GROUP_SECRET_BYTES = 32;
export const GROUP_SECRET_B64_LENGTH = 43;

const VERSIONED_FRAGMENT_PATTERN = /^v([1-9]\d*)\.(.+)$/;

export type ParsedGroupFragment =
  | { readonly status: 'empty' }
  | {
      readonly status: 'valid';
      readonly version: typeof PROTOCOL_VERSION;
      readonly secret: string;
      readonly secretBytes: Uint8Array;
    }
  | { readonly status: 'unsupported_version'; readonly version: number }
  | { readonly status: 'invalid' };

/**
 * Generates a fresh cryptographically random 256-bit group secret encoded as 43-char Base64URL.
 */
export function generateGroupSecret(): string {
  const bytes = new Uint8Array(GROUP_SECRET_BYTES);
  crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

/**
 * Validates and decodes a 43-character Base64URL group secret into its raw 32 bytes.
 */
export function decodeGroupSecret(secret: string): Uint8Array {
  if (secret.length !== GROUP_SECRET_B64_LENGTH) {
    throw new CryptoError(
      'invalid_secret',
      `Group secret must be exactly ${GROUP_SECRET_B64_LENGTH} Base64URL characters`,
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = decodeBase64Url(secret);
  } catch {
    throw new CryptoError('invalid_secret', 'Group secret is not valid canonical Base64URL');
  }

  if (bytes.byteLength !== GROUP_SECRET_BYTES) {
    throw new CryptoError(
      'invalid_secret',
      `Group secret must decode to ${GROUP_SECRET_BYTES} bytes`,
    );
  }

  return bytes;
}

/**
 * Returns true if the given string is a syntactically valid v1 group secret.
 */
export function isValidGroupSecret(secret: string): boolean {
  try {
    decodeGroupSecret(secret);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a URL hash fragment (with or without leading '#') into a typed link result.
 */
export function parseGroupFragment(fragment: string): ParsedGroupFragment {
  const raw = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (raw.length === 0) {
    return { status: 'empty' };
  }

  const match = VERSIONED_FRAGMENT_PATTERN.exec(raw);
  if (!match) {
    return { status: 'invalid' };
  }

  const versionPart = match[1];
  const secretPart = match[2];
  if (versionPart === undefined || secretPart === undefined) {
    return { status: 'invalid' };
  }

  const version = Number.parseInt(versionPart, 10);
  if (version !== PROTOCOL_VERSION) {
    return { status: 'unsupported_version', version };
  }

  try {
    const secretBytes = decodeGroupSecret(secretPart);
    return {
      status: 'valid',
      version: PROTOCOL_VERSION,
      secret: secretPart,
      secretBytes,
    };
  } catch {
    return { status: 'invalid' };
  }
}

/**
 * Formats a validated group secret as a v1 URL fragment ("#v1.<secret>").
 */
export function formatGroupFragment(secret: string): string {
  decodeGroupSecret(secret);
  return `#v${PROTOCOL_VERSION}.${secret}`;
}

/**
 * Builds the canonical shareable group URL ("https://<host>/#v1.<secret>") for a given origin.
 */
export function buildGroupUrl(origin: string, secret: string): string {
  const parsedOrigin = new URL(origin).origin;
  return `${parsedOrigin}/${formatGroupFragment(secret)}`;
}
