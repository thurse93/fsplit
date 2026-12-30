export const THIRD_PARTY_NOTICES_URL = '/THIRD_PARTY_NOTICES.txt';

export type ThirdPartyNoticesResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'dev_unavailable' | 'error' };

function looksLikeHtmlDocument(contentType: string, body: string): boolean {
  if (contentType.toLowerCase().includes('text/html')) {
    return true;
  }
  const head = body.trimStart().slice(0, 32).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

/**
 * Lazily fetches `/THIRD_PARTY_NOTICES.txt` and distinguishes real plain-text
 * license bundles from Vite's dev-server HTML SPA fallback.
 */
export async function fetchThirdPartyNotices(
  fetchFn: typeof fetch = fetch,
): Promise<ThirdPartyNoticesResult> {
  try {
    const response = await fetchFn(THIRD_PARTY_NOTICES_URL, {
      headers: { Accept: 'text/plain' },
    });

    if (!response.ok) {
      return { ok: false, reason: 'error' };
    }

    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();

    if (looksLikeHtmlDocument(contentType, text)) {
      return { ok: false, reason: 'dev_unavailable' };
    }

    if (text.trim().length === 0) {
      return { ok: false, reason: 'error' };
    }

    return { ok: true, text };
  } catch {
    return { ok: false, reason: 'error' };
  }
}
