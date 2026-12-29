import { describe, expect, it } from 'vitest';
import {
  ACCESS_TOKEN_B64_LENGTH,
  AES_GCM_IV_B64_LENGTH,
  AES_GCM_IV_BYTES,
  buildEventAad,
  buildGroupUrl,
  CryptoError,
  decodeBase64Url,
  decodeGroupSecret,
  decryptEvent,
  deriveGroupKeys,
  encodeBase64Url,
  encryptEvent,
  formatGroupFragment,
  generateGroupSecret,
  GROUP_ID_B64_LENGTH,
  GROUP_SECRET_B64_LENGTH,
  GROUP_SECRET_BYTES,
  isValidGroupSecret,
  MAX_EVENT_PAYLOAD_BYTES,
  parseGroupFragment,
  PROTOCOL_VERSION,
} from './index';

const textEncoder = new TextEncoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

/**
 * Independent RFC 5869 HKDF-SHA-256 implementation using raw HMAC-SHA-256
 * to cross-check WebCrypto HKDF derivation parameters without trusting shared code.
 */
async function referenceHkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length: number,
): Promise<Uint8Array> {
  // HKDF-Extract(salt, IKM) = HMAC-SHA-256(key=salt, msg=IKM)
  const saltKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const prk = new Uint8Array(await crypto.subtle.sign('HMAC', saltKey, toArrayBuffer(ikm)));

  // HKDF-Expand(PRK, info, L)
  const prkKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(prk),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const infoBytes = textEncoder.encode(info);
  const blocks = Math.ceil(length / 32);
  const okm = new Uint8Array(blocks * 32);
  let previousBlock = new Uint8Array(0);

  for (let counter = 1; counter <= blocks; counter += 1) {
    const input = new Uint8Array(previousBlock.length + infoBytes.length + 1);
    input.set(previousBlock, 0);
    input.set(infoBytes, previousBlock.length);
    input[input.length - 1] = counter;

    previousBlock = new Uint8Array(await crypto.subtle.sign('HMAC', prkKey, toArrayBuffer(input)));
    okm.set(previousBlock, (counter - 1) * 32);
  }

  return okm.slice(0, length);
}

async function expectCryptoError(
  promise: Promise<unknown>,
  code: CryptoError['code'],
): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected CryptoError(${code}) to be thrown`);
  } catch (err) {
    expect(err).toBeInstanceOf(CryptoError);
    expect((err as CryptoError).code).toBe(code);
  }
}

describe('base64url', () => {
  it('roundtrips empty, short, standard, and large byte arrays without padding', () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([251, 255, 191]), // produces '-' and '_' in Base64URL
      Uint8Array.from({ length: 32 }, (_, i) => i * 7),
      Uint8Array.from({ length: 20_000 }, (_, i) => i % 256),
    ];

    for (const sample of samples) {
      const encoded = encodeBase64Url(sample);
      expect(encoded).not.toContain('=');
      expect(encoded).not.toContain('+');
      expect(encoded).not.toContain('/');
      expect(decodeBase64Url(encoded)).toEqual(sample);
    }
  });

  it('rejects padding, non-url-safe characters, invalid lengths, and non-canonical trailing bits', () => {
    expect(() => decodeBase64Url('AA==')).toThrow();
    expect(() => decodeBase64Url('ab+cd')).toThrow();
    expect(() => decodeBase64Url('ab/cd')).toThrow();
    expect(() => decodeBase64Url('ab cd')).toThrow();
    expect(() => decodeBase64Url('A')).toThrow();
    expect(() => decodeBase64Url('AAAAA')).toThrow();
    // 0x00 encodes canonically to "AA"; "AB" sets an unused trailing bit.
    expect(() => decodeBase64Url('AB')).toThrow();
  });
});

describe('group link & fragment parsing', () => {
  it('generates valid 256-bit secrets and builds canonical URLs', () => {
    const s1 = generateGroupSecret();
    const s2 = generateGroupSecret();

    expect(s1).not.toBe(s2);
    expect(s1).toHaveLength(GROUP_SECRET_B64_LENGTH);
    expect(isValidGroupSecret(s1)).toBe(true);
    expect(decodeGroupSecret(s1)).toHaveLength(GROUP_SECRET_BYTES);
    expect(formatGroupFragment(s1)).toBe(`#v1.${s1}`);
    expect(buildGroupUrl('https://split.example.org/', s1)).toBe(
      `https://split.example.org/#v1.${s1}`,
    );
  });

  it('parses empty, valid, unsupported_version, and invalid fragments accurately', () => {
    const secret = generateGroupSecret();

    expect(parseGroupFragment('')).toEqual({ status: 'empty' });
    expect(parseGroupFragment('#')).toEqual({ status: 'empty' });

    const withHash = parseGroupFragment(`#v1.${secret}`);
    expect(withHash.status).toBe('valid');
    if (withHash.status === 'valid') {
      expect(withHash.version).toBe(PROTOCOL_VERSION);
      expect(withHash.secret).toBe(secret);
      expect(withHash.secretBytes).toEqual(decodeGroupSecret(secret));
    }

    const withoutHash = parseGroupFragment(`v1.${secret}`);
    expect(withoutHash.status).toBe('valid');

    expect(parseGroupFragment(`#v2.${secret}`)).toEqual({
      status: 'unsupported_version',
      version: 2,
    });
    expect(parseGroupFragment('#v10.anything')).toEqual({
      status: 'unsupported_version',
      version: 10,
    });

    expect(parseGroupFragment('#v0.' + secret)).toEqual({ status: 'invalid' });
    expect(parseGroupFragment('#v01.' + secret)).toEqual({ status: 'invalid' });
    expect(parseGroupFragment('##v1.' + secret)).toEqual({ status: 'invalid' });
    expect(parseGroupFragment('#v1.')).toEqual({ status: 'invalid' });
    expect(parseGroupFragment('#v1.too-short')).toEqual({ status: 'invalid' });
    expect(parseGroupFragment('#random-junk')).toEqual({ status: 'invalid' });
  });

  it('rejects secrets with non-canonical trailing bits', () => {
    const allZeroSecret = encodeBase64Url(new Uint8Array(GROUP_SECRET_BYTES));
    expect(allZeroSecret).toBe('A'.repeat(GROUP_SECRET_B64_LENGTH));
    expect(isValidGroupSecret(allZeroSecret)).toBe(true);

    // Flip the lowest bit in the 43rd char (unused trailing bit for 32 bytes).
    const nonCanonical = `${'A'.repeat(GROUP_SECRET_B64_LENGTH - 1)}B`;
    expect(isValidGroupSecret(nonCanonical)).toBe(false);
    expect(parseGroupFragment(`#v1.${nonCanonical}`)).toEqual({ status: 'invalid' });
  });
});

describe('HKDF-SHA-256 key derivation', () => {
  it('matches an independent RFC 5869 HMAC-SHA-256 reference derivation byte-for-byte', async () => {
    const rawSecret = Uint8Array.from({ length: 32 }, (_, i) => i);
    const secret = encodeBase64Url(rawSecret);
    const zeroSalt = new Uint8Array(32);

    const keys = await deriveGroupKeys(secret);

    const expectedGroupId = encodeBase64Url(
      await referenceHkdfSha256(rawSecret, zeroSalt, 'fsplit:v1:group-id', 16),
    );
    const expectedAccessToken = encodeBase64Url(
      await referenceHkdfSha256(rawSecret, zeroSalt, 'fsplit:v1:access-token', 32),
    );
    const expectedEncKeyRaw = await referenceHkdfSha256(
      rawSecret,
      zeroSalt,
      'fsplit:v1:enc-key',
      32,
    );

    expect(keys.version).toBe(1);
    expect(keys.secret).toBe(secret);
    expect(keys.groupId).toBe(expectedGroupId);
    expect(keys.groupId).toHaveLength(GROUP_ID_B64_LENGTH);
    expect(keys.accessToken).toBe(expectedAccessToken);
    expect(keys.accessToken).toHaveLength(ACCESS_TOKEN_B64_LENGTH);
    expect(keys.encKey.extractable).toBe(false);
    expect(keys.encKey.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect(keys.encKey.usages).toContain('encrypt');
    expect(keys.encKey.usages).toContain('decrypt');

    // Verify derived encKey matches expectedEncKeyRaw by cross-decrypting an encrypted envelope.
    const eventId = '550e8400-e29b-41d4-a716-446655440000';
    const payload = {
      type: 'group.init',
      data: {
        name: 'Urlaub Italien 2026',
        currencyCode: 'EUR',
        minorUnitDigits: 2,
        createdAt: '2026-08-01T10:15:00Z',
      },
    };
    const envelope = await encryptEvent(keys, eventId, payload);

    const refAesKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(expectedEncKeyRaw),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const aad = textEncoder.encode(`fsplit:v1|${expectedGroupId}|${eventId}`);
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(decodeBase64Url(envelope.iv)),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      refAesKey,
      toArrayBuffer(decodeBase64Url(envelope.payload)),
    );

    expect(JSON.parse(new TextDecoder().decode(decrypted))).toEqual(payload);
  });

  it('derives distinct outputs for distinct secrets and rejects invalid secrets', async () => {
    const keysA = await deriveGroupKeys(generateGroupSecret());
    const keysB = await deriveGroupKeys(generateGroupSecret());

    expect(keysA.groupId).not.toBe(keysB.groupId);
    expect(keysA.accessToken).not.toBe(keysB.accessToken);

    await expectCryptoError(deriveGroupKeys('not-a-valid-secret'), 'invalid_secret');
  });
});

describe('AES-256-GCM event encryption & decryption', () => {
  const eventId = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
  const otherEventId = 'c2a8f7b0-1e4a-4c3b-9b5e-1d2c3b4a5e6f';

  it('encrypts and decrypts structured Unicode payloads with fresh random IVs', async () => {
    const keys = await deriveGroupKeys(generateGroupSecret());
    const plaintext = {
      type: 'entry.upsert',
      data: {
        entryId: eventId,
        kind: 'expense',
        description: 'Pizza, Wein & Käse 🍕',
        date: '2026-08-02',
        amount: 4550,
      },
    };

    const env1 = await encryptEvent(keys, eventId, plaintext);
    const env2 = await encryptEvent(keys, eventId, plaintext);

    expect(env1.v).toBe(1);
    expect(env1.eventId).toBe(eventId);
    expect(env1.iv).toHaveLength(AES_GCM_IV_B64_LENGTH);
    expect(decodeBase64Url(env1.iv)).toHaveLength(AES_GCM_IV_BYTES);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.payload).not.toBe(env2.payload);

    expect(await decryptEvent(keys, env1)).toEqual(plaintext);
    expect(await decryptEvent(keys, env2)).toEqual(plaintext);
  });

  it('fails authentication on ciphertext, IV, key, eventId, or groupId tampering', async () => {
    const keysA = await deriveGroupKeys(generateGroupSecret());
    const keysB = await deriveGroupKeys(generateGroupSecret());
    const envelope = await encryptEvent(keysA, eventId, {
      type: 'entry.delete',
      data: { eventId },
    });

    // 1. Wrong group key
    await expectCryptoError(
      decryptEvent({ groupId: keysA.groupId, encKey: keysB.encKey }, envelope),
      'decryption_failed',
    );

    // 2. Swapped groupId (AAD mismatch)
    await expectCryptoError(
      decryptEvent({ groupId: keysB.groupId, encKey: keysA.encKey }, envelope),
      'decryption_failed',
    );

    // 3. Swapped eventId (AAD mismatch)
    await expectCryptoError(
      decryptEvent(keysA, { ...envelope, eventId: otherEventId }),
      'decryption_failed',
    );

    // 4. Bit-flipped ciphertext
    const tamperedPayload = decodeBase64Url(envelope.payload);
    tamperedPayload[0] = (tamperedPayload[0] ?? 0) ^ 0x01;
    await expectCryptoError(
      decryptEvent(keysA, { ...envelope, payload: encodeBase64Url(tamperedPayload) }),
      'decryption_failed',
    );

    // 5. Bit-flipped IV
    const tamperedIv = decodeBase64Url(envelope.iv);
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0x80;
    await expectCryptoError(
      decryptEvent(keysA, { ...envelope, iv: encodeBase64Url(tamperedIv) }),
      'decryption_failed',
    );
  });

  it('validates protocol version, envelope structure, AAD inputs, and payload size limit', async () => {
    const keys = await deriveGroupKeys(generateGroupSecret());
    const envelope = await encryptEvent(keys, eventId, { ok: true });

    expect(buildEventAad(keys.groupId, eventId)).toBe(`fsplit:v1|${keys.groupId}|${eventId}`);
    expect(() => buildEventAad('invalid', eventId)).toThrow(CryptoError);
    expect(() => buildEventAad(keys.groupId, 'not-a-uuid')).toThrow(CryptoError);
    expect(() => buildEventAad(keys.groupId, '550E8400-E29B-41D4-A716-446655440000')).toThrow(
      CryptoError,
    );

    await expectCryptoError(decryptEvent(keys, { ...envelope, v: 2 }), 'unsupported_version');
    await expectCryptoError(decryptEvent(keys, { ...envelope, iv: 'short' }), 'invalid_envelope');
    await expectCryptoError(
      decryptEvent(keys, { ...envelope, payload: encodeBase64Url(new Uint8Array(15)) }),
      'invalid_envelope',
    );

    // Exact 8 KiB boundary (8192 bytes ciphertext including 16-byte AES-GCM auth tag)
    expect(MAX_EVENT_PAYLOAD_BYTES).toBe(8 * 1024);
    const wrapperBytes = textEncoder.encode(JSON.stringify({ pad: '' })).byteLength;
    const maxPadLength = MAX_EVENT_PAYLOAD_BYTES - 16 - wrapperBytes;

    const exactLimitEnvelope = await encryptEvent(keys, eventId, {
      pad: 'x'.repeat(maxPadLength),
    });
    expect(decodeBase64Url(exactLimitEnvelope.payload)).toHaveLength(MAX_EVENT_PAYLOAD_BYTES);

    // Oversized outgoing payload (> 8 KiB ciphertext including 16-byte tag)
    const oversized = { pad: 'x'.repeat(maxPadLength + 1) };
    await expectCryptoError(encryptEvent(keys, eventId, oversized), 'payload_too_large');

    // Non-JSON plaintext encrypted with valid key and AAD
    const iv = new Uint8Array(AES_GCM_IV_BYTES);
    crypto.getRandomValues(iv);
    const badJsonCiphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(textEncoder.encode(buildEventAad(keys.groupId, eventId))),
          tagLength: 128,
        },
        keys.encKey,
        toArrayBuffer(textEncoder.encode('{not valid json')),
      ),
    );
    await expectCryptoError(
      decryptEvent(keys, {
        eventId,
        v: 1,
        iv: encodeBase64Url(iv),
        payload: encodeBase64Url(badJsonCiphertext),
      }),
      'invalid_plaintext',
    );
  });
});
