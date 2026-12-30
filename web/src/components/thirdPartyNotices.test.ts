import { describe, expect, it, vi } from 'vitest';
import { fetchThirdPartyNotices, THIRD_PARTY_NOTICES_URL } from './thirdPartyNotices';

describe('fetchThirdPartyNotices', () => {
  it('returns plain-text notices on 200 text/plain response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('Third-Party Notices\npreact@11.3.0 (MIT)\n', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    );

    const result = await fetchThirdPartyNotices(fetchMock);
    expect(fetchMock).toHaveBeenCalledWith(THIRD_PARTY_NOTICES_URL, {
      headers: { Accept: 'text/plain' },
    });
    expect(result).toEqual({
      ok: true,
      text: 'Third-Party Notices\npreact@11.3.0 (MIT)\n',
    });
  });

  it('detects Vite dev-server HTML fallback via content-type', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<!doctype html><html><body></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );

    const result = await fetchThirdPartyNotices(fetchMock);
    expect(result).toEqual({ ok: false, reason: 'dev_unavailable' });
  });

  it('detects HTML fallback even without text/html content-type header', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('  <!DOCTYPE html><html></html>', { status: 200 }));

    const result = await fetchThirdPartyNotices(fetchMock);
    expect(result).toEqual({ ok: false, reason: 'dev_unavailable' });
  });

  it('returns error on non-OK HTTP status, empty body, or network failure', async () => {
    const notFound = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Not found', { status: 404 }));
    expect(await fetchThirdPartyNotices(notFound)).toEqual({ ok: false, reason: 'error' });

    const empty = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('   \n', { status: 200, headers: { 'content-type': 'text/plain' } }),
      );
    expect(await fetchThirdPartyNotices(empty)).toEqual({ ok: false, reason: 'error' });

    const networkError = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await fetchThirdPartyNotices(networkError)).toEqual({ ok: false, reason: 'error' });
  });
});
