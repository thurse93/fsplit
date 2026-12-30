import { encodeBase64Url, toArrayBuffer } from './base64url';
import { decodeGroupSecret, PROTOCOL_VERSION } from './link';

export const GROUP_ID_BYTES = 16;
export const GROUP_ID_B64_LENGTH = 22;
export const ACCESS_TOKEN_BYTES = 32;
export const ACCESS_TOKEN_B64_LENGTH = 43;

const textEncoder = new TextEncoder();

// Protocol v1 specifies a fixed 32-byte all-zero salt for HKDF-SHA-256.
const HKDF_SALT = new ArrayBuffer(32);
const INFO_GROUP_ID = toArrayBuffer(textEncoder.encode('fsplit:v1:group-id'));
const INFO_ENC_KEY = toArrayBuffer(textEncoder.encode('fsplit:v1:enc-key'));
const INFO_ACCESS_TOKEN = toArrayBuffer(textEncoder.encode('fsplit:v1:access-token'));

export interface GroupKeys {
  readonly version: typeof PROTOCOL_VERSION;
  readonly secret: string;
  readonly groupId: string;
  readonly encKey: CryptoKey;
  readonly accessToken: string;
}

/**
 * Deterministically derives groupId, non-extractable AES-256-GCM encKey, and accessToken
 * from a v1 group secret using HKDF-SHA-256.
 */
export async function deriveGroupKeys(secret: string): Promise<GroupKeys> {
  const secretBytes = decodeGroupSecret(secret);

  const ikmKey = await crypto.subtle.importKey('raw', toArrayBuffer(secretBytes), 'HKDF', false, [
    'deriveBits',
    'deriveKey',
  ]);

  const [groupIdBits, encKey, accessTokenBits] = await Promise.all([
    crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: INFO_GROUP_ID,
      },
      ikmKey,
      GROUP_ID_BYTES * 8,
    ),
    crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: INFO_ENC_KEY,
      },
      ikmKey,
      {
        name: 'AES-GCM',
        length: 256,
      },
      false,
      ['encrypt', 'decrypt'],
    ),
    crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: INFO_ACCESS_TOKEN,
      },
      ikmKey,
      ACCESS_TOKEN_BYTES * 8,
    ),
  ]);

  return {
    version: PROTOCOL_VERSION,
    secret,
    groupId: encodeBase64Url(new Uint8Array(groupIdBits)),
    encKey,
    accessToken: encodeBase64Url(new Uint8Array(accessTokenBits)),
  };
}
