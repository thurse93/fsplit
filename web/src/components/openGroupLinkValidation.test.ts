import { describe, expect, it } from 'vitest';
import { buildGroupUrl, generateGroupSecret } from '../crypto/link';
import { parseAndValidateGroupLink } from './openGroupLinkValidation';

describe('parseAndValidateGroupLink', () => {
  const origin = 'https://fsplit.example';

  it('accepts a valid canonical full group link for the same origin', () => {
    const secret = generateGroupSecret();
    const url = buildGroupUrl(origin, secret);

    expect(parseAndValidateGroupLink(url, origin)).toEqual({
      ok: true,
      secret,
    });
  });

  it('trims surrounding whitespace and newlines around a valid link', () => {
    const secret = generateGroupSecret();
    const url = `  \n${buildGroupUrl(origin, secret)}\t\n `;

    expect(parseAndValidateGroupLink(url, origin)).toEqual({
      ok: true,
      secret,
    });
  });

  it('accepts valid http localhost links and benign query parameters before the hash', () => {
    const localOrigin = 'http://localhost:5173';
    const secret = generateGroupSecret();
    const url = `${localOrigin}/?ref=chat#v1.${secret}`;

    expect(parseAndValidateGroupLink(url, localOrigin)).toEqual({
      ok: true,
      secret,
    });
  });

  it('rejects empty or whitespace-only input', () => {
    expect(parseAndValidateGroupLink('', origin)).toEqual({ ok: false, code: 'empty' });
    expect(parseAndValidateGroupLink('   \n\t ', origin)).toEqual({ ok: false, code: 'empty' });
  });

  it('rejects bare fragments because only full links are supported', () => {
    const secret = generateGroupSecret();

    expect(parseAndValidateGroupLink(`#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'invalid_url',
    });
    expect(parseAndValidateGroupLink(`v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'invalid_url',
    });
  });

  it('rejects non-URL strings and non-http(s) schemes', () => {
    const secret = generateGroupSecret();

    expect(parseAndValidateGroupLink('not a url', origin)).toEqual({
      ok: false,
      code: 'invalid_url',
    });
    expect(parseAndValidateGroupLink(`javascript:alert(1)#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'invalid_url',
    });
    expect(parseAndValidateGroupLink(`ftp://fsplit.example/#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'invalid_url',
    });
  });

  it('rejects links from a different origin, scheme, or port', () => {
    const secret = generateGroupSecret();

    expect(parseAndValidateGroupLink(`https://other.example/#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'origin_mismatch',
      linkOrigin: 'https://other.example',
      expectedOrigin: origin,
    });

    expect(parseAndValidateGroupLink(`http://fsplit.example/#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'origin_mismatch',
      linkOrigin: 'http://fsplit.example',
      expectedOrigin: origin,
    });

    expect(parseAndValidateGroupLink(`https://fsplit.example:8443/#v1.${secret}`, origin)).toEqual({
      ok: false,
      code: 'origin_mismatch',
      linkOrigin: 'https://fsplit.example:8443',
      expectedOrigin: origin,
    });
  });

  it('rejects same-origin links without a key fragment', () => {
    expect(parseAndValidateGroupLink('https://fsplit.example/', origin)).toEqual({
      ok: false,
      code: 'missing_key',
    });
    expect(parseAndValidateGroupLink('https://fsplit.example/#', origin)).toEqual({
      ok: false,
      code: 'missing_key',
    });
  });

  it('reports unsupported protocol versions explicitly', () => {
    const secret = generateGroupSecret();

    expect(parseAndValidateGroupLink(`https://fsplit.example/#v2.${secret}`, origin)).toEqual({
      ok: false,
      code: 'unsupported_version',
      version: 2,
    });
  });

  it('rejects malformed or truncated v1 group keys', () => {
    expect(parseAndValidateGroupLink('https://fsplit.example/#v1.too-short', origin)).toEqual({
      ok: false,
      code: 'invalid_key',
    });
    expect(parseAndValidateGroupLink('https://fsplit.example/#random-fragment', origin)).toEqual({
      ok: false,
      code: 'invalid_key',
    });
  });
});
