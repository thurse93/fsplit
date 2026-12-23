import { decodeBase64Url, encodeBase64Url, toArrayBuffer } from './base64url';
import { CryptoError } from './errors';
import { GROUP_ID_B64_LENGTH, GROUP_ID_BYTES, type GroupKeys } from './keys';
import { PROTOCOL_VERSION } from './link';

export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_IV_B64_LENGTH = 16;
export const AES_GCM_TAG_BYTES = 16;
export const AES_GCM_TAG_BITS = AES_GCM_TAG_BYTES * 8;
export const MAX_EVENT_PAYLOAD_BYTES = 16 * 1024;

const LOWERCASE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export interface EncryptedEventEnvelope {
  readonly eventId: string;
  readonly v: number;
  readonly iv: string;
  readonly payload: string;
}

export type EventEncryptionContext = Pick<GroupKeys, 'groupId' | 'encKey'>;

function assertValidGroupId(groupId: string): void {
  if (groupId.length !== GROUP_ID_B64_LENGTH) {
    throw new CryptoError(
      'invalid_group_id',
      `groupId must be exactly ${GROUP_ID_B64_LENGTH} Base64URL characters`,
    );
  }

  let decoded: Uint8Array;
  try {
    decoded = decodeBase64Url(groupId);
  } catch {
    throw new CryptoError('invalid_group_id', 'groupId is not valid canonical Base64URL');
  }

  if (decoded.byteLength !== GROUP_ID_BYTES) {
    throw new CryptoError('invalid_group_id', `groupId must decode to ${GROUP_ID_BYTES} bytes`);
  }
}

function assertValidEventId(eventId: string): void {
  if (!LOWERCASE_UUID_PATTERN.test(eventId)) {
    throw new CryptoError('invalid_event_id', 'eventId must be a lowercase hyphenated UUID');
  }
}

/**
 * Builds the canonical AAD string ("fsplit:v1|<groupId>|<eventId>") binding ciphertext
 * to protocol version, group, and event identity.
 */
export function buildEventAad(groupId: string, eventId: string): string {
  assertValidGroupId(groupId);
  assertValidEventId(eventId);
  return `fsplit:v${PROTOCOL_VERSION}|${groupId}|${eventId}`;
}

/**
 * Encrypts a JSON-serializable event payload into a v1 AES-256-GCM event envelope
 * with a fresh random 12-byte IV and canonical AAD.
 */
export async function encryptEvent(
  ctx: EventEncryptionContext,
  eventId: string,
  plaintext: unknown,
): Promise<EncryptedEventEnvelope> {
  const aad = toArrayBuffer(textEncoder.encode(buildEventAad(ctx.groupId, eventId)));

  const json = JSON.stringify(plaintext);
  if (typeof json !== 'string') {
    throw new CryptoError('invalid_plaintext', 'Event payload must be JSON-serializable');
  }

  const plaintextBuffer = toArrayBuffer(textEncoder.encode(json));
  const ivBytes = new Uint8Array(AES_GCM_IV_BYTES);
  crypto.getRandomValues(ivBytes);

  const ciphertextBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(ivBytes),
      additionalData: aad,
      tagLength: AES_GCM_TAG_BITS,
    },
    ctx.encKey,
    plaintextBuffer,
  );

  const ciphertextBytes = new Uint8Array(ciphertextBuffer);
  if (ciphertextBytes.byteLength > MAX_EVENT_PAYLOAD_BYTES) {
    throw new CryptoError(
      'payload_too_large',
      `Encrypted event payload exceeds ${MAX_EVENT_PAYLOAD_BYTES} bytes`,
    );
  }

  return {
    eventId,
    v: PROTOCOL_VERSION,
    iv: encodeBase64Url(ivBytes),
    payload: encodeBase64Url(ciphertextBytes),
  };
}

/**
 * Decrypts and authenticates a v1 AES-256-GCM event envelope and parses its UTF-8 JSON payload.
 */
export async function decryptEvent<T = unknown>(
  ctx: EventEncryptionContext,
  envelope: EncryptedEventEnvelope,
): Promise<T> {
  if (envelope.v !== PROTOCOL_VERSION) {
    throw new CryptoError(
      'unsupported_version',
      `Unsupported event protocol version: ${String(envelope.v)}`,
    );
  }

  const aad = toArrayBuffer(textEncoder.encode(buildEventAad(ctx.groupId, envelope.eventId)));

  if (envelope.iv.length !== AES_GCM_IV_B64_LENGTH) {
    throw new CryptoError(
      'invalid_envelope',
      `Event IV must be exactly ${AES_GCM_IV_B64_LENGTH} Base64URL characters`,
    );
  }

  let ivBytes: Uint8Array;
  let payloadBytes: Uint8Array;
  try {
    ivBytes = decodeBase64Url(envelope.iv);
    payloadBytes = decodeBase64Url(envelope.payload);
  } catch {
    throw new CryptoError('invalid_envelope', 'Event IV or payload is not valid Base64URL');
  }

  if (ivBytes.byteLength !== AES_GCM_IV_BYTES) {
    throw new CryptoError('invalid_envelope', `Event IV must decode to ${AES_GCM_IV_BYTES} bytes`);
  }

  if (payloadBytes.byteLength < AES_GCM_TAG_BYTES) {
    throw new CryptoError('invalid_envelope', 'Encrypted payload is shorter than AES-GCM auth tag');
  }

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(ivBytes),
        additionalData: aad,
        tagLength: AES_GCM_TAG_BITS,
      },
      ctx.encKey,
      toArrayBuffer(payloadBytes),
    );
  } catch {
    throw new CryptoError('decryption_failed', 'Failed to decrypt or authenticate event payload');
  }

  try {
    const json = textDecoder.decode(new Uint8Array(decryptedBuffer));
    return JSON.parse(json) as T;
  } catch {
    throw new CryptoError('invalid_plaintext', 'Decrypted event payload is not valid UTF-8 JSON');
  }
}
