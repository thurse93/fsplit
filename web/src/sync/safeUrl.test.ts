import 'fake-indexeddb/auto';

import { describe, expect, it } from 'vitest';
import { parseSafeHttpUrl } from './index';

describe('parseSafeHttpUrl', () => {
  it('accepts valid http/https URLs up to 2048 chars and trims surrounding whitespace', () => {
    const maxValid = `https://legal.example.com/${'a'.repeat(2048 - 'https://legal.example.com/'.length)}`;
    expect(parseSafeHttpUrl('  https://legal.example.com/privacy?a=1#s  ')).toBe(
      'https://legal.example.com/privacy?a=1#s',
    );
    expect(parseSafeHttpUrl('http://legal.example.com:8080/imprint')).toBe(
      'http://legal.example.com:8080/imprint',
    );
    expect(parseSafeHttpUrl(maxValid)).toBe(maxValid);
  });

  it('rejects non-http(s) schemes, relative paths, control chars, whitespace, and overly long URLs', () => {
    const tooLong = `https://legal.example.com/${'a'.repeat(2049 - 'https://legal.example.com/'.length)}`;
    for (const invalid of [
      null,
      undefined,
      123,
      '',
      '   ',
      '/privacy',
      '//legal.example.com/privacy',
      'javascript:alert(1)',
      'data:text/html,hi',
      'mailto:ops@example.com',
      'ftp://legal.example.com/privacy',
      'https://legal.example.com/my privacy',
      'https://legal.example.com/privacy\nnext',
      'https://legal.example.com/privacy\u0000',
      'https://legal.example.com/privacy\u007f',
      tooLong,
    ]) {
      expect(parseSafeHttpUrl(invalid)).toBeNull();
    }
  });
});
