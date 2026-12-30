const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

/**
 * Encodes raw bytes as unpadded RFC 4648 section 5 Base64URL.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes an unpadded RFC 4648 section 5 Base64URL string strictly,
 * rejecting padding, invalid characters, invalid lengths, and non-canonical trailing bits.
 */
export function decodeBase64Url(input: string): Uint8Array {
  if (!BASE64URL_PATTERN.test(input) || input.length % 4 === 1) {
    throw new Error('Invalid Base64URL encoding');
  }

  if (input.length === 0) {
    return new Uint8Array(0);
  }

  const padLength = (4 - (input.length % 4)) % 4;
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLength);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  // Enforce canonical encoding so non-zero unused trailing bits are rejected.
  if (encodeBase64Url(bytes) !== input) {
    throw new Error('Non-canonical Base64URL encoding');
  }

  return bytes;
}

/**
 * Copies a Uint8Array into a standalone ArrayBuffer for WebCrypto BufferSource compatibility.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
