import { describe, expect, it } from 'vitest';

describe('vitest setup', () => {
  it('runs unit tests with WebCrypto available', () => {
    expect(1 + 1).toBe(2);
    expect(typeof crypto.getRandomValues).toBe('function');
  });
});
