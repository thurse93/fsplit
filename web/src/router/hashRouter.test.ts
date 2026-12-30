import { describe, expect, it } from 'vitest';
import { formatGroupFragment, generateGroupSecret } from '../crypto';
import { parseHashRoute } from './hashRouter';

describe('parseHashRoute', () => {
  it('routes empty fragments to home', () => {
    expect(parseHashRoute('')).toEqual({ view: 'home' });
    expect(parseHashRoute('#')).toEqual({ view: 'home' });
  });

  it('routes valid v1 fragments to group view', () => {
    const secret = generateGroupSecret();
    expect(parseHashRoute(formatGroupFragment(secret))).toEqual({
      view: 'group',
      secret,
    });
  });

  it('routes future protocol versions to unsupported_version error', () => {
    const secret = generateGroupSecret();
    expect(parseHashRoute(`#v2.${secret}`)).toEqual({
      view: 'link_error',
      reason: 'unsupported_version',
      version: 2,
    });
  });

  it('routes malformed fragments to invalid error', () => {
    expect(parseHashRoute('#not-a-valid-link')).toEqual({
      view: 'link_error',
      reason: 'invalid',
    });
  });
});
