import 'fake-indexeddb/auto';

import { describe, expect, it } from 'vitest';
import { parseAnnouncementText } from './index';

describe('parseAnnouncementText (XSS-safe token parser)', () => {
  it('parses bold, italic, and valid http/https links', () => {
    const tokens = parseAnnouncementText(
      'Check **bold**, *italic*, and [docs](https://example.org/help?x=1).',
    );
    expect(tokens).toEqual([
      { type: 'text', text: 'Check ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ', ' },
      { type: 'italic', text: 'italic' },
      { type: 'text', text: ', and ' },
      { type: 'link', label: 'docs', href: 'https://example.org/help?x=1' },
      { type: 'text', text: '.' },
    ]);
  });

  it('treats HTML tags, javascript/data URLs, and unclosed markers strictly as plain text', () => {
    const xssInput =
      '<script>alert(1)</script> [bad](javascript:alert(1)) [bad2](data:text/html,hi) **unclosed *ok*';
    const tokens = parseAnnouncementText(xssInput);
    expect(tokens).toEqual([
      {
        type: 'text',
        text: '<script>alert(1)</script> [bad](javascript:alert(1)) [bad2](data:text/html,hi) **unclosed ',
      },
      { type: 'italic', text: 'ok' },
    ]);
  });
});
