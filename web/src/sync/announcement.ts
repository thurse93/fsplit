export type AnnouncementToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'bold'; readonly text: string }
  | { readonly type: 'italic'; readonly text: string }
  | { readonly type: 'link'; readonly label: string; readonly href: string };

function pushText(tokens: AnnouncementToken[], text: string): void {
  if (text.length === 0) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === 'text') {
    tokens[tokens.length - 1] = { type: 'text', text: last.text + text };
  } else {
    tokens.push({ type: 'text', text });
  }
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

/**
 * Validates that a link URL uses strictly http: or https: and contains no control characters.
 */
function parseSafeHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || hasControlOrWhitespace(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Safely parses an operator announcement string into structured tokens without HTML execution.
 * Supports only **bold**, *italic*, and [label](https?://...) links; all other text is literal.
 */
export function parseAnnouncementText(input: string): AnnouncementToken[] {
  const tokens: AnnouncementToken[] = [];
  let i = 0;

  while (i < input.length) {
    // 1. Bold: **text**
    if (input[i] === '*' && input[i + 1] === '*') {
      const closeIndex = input.indexOf('**', i + 2);
      if (closeIndex > i + 2) {
        const inner = input.slice(i + 2, closeIndex);
        if (inner.trim().length > 0) {
          tokens.push({ type: 'bold', text: inner });
          i = closeIndex + 2;
          continue;
        }
      }
      pushText(tokens, '**');
      i += 2;
      continue;
    }

    // 2. Italic: *text*
    if (input[i] === '*') {
      const closeIndex = input.indexOf('*', i + 1);
      if (closeIndex > i + 1) {
        const inner = input.slice(i + 1, closeIndex);
        if (inner.trim().length > 0) {
          tokens.push({ type: 'italic', text: inner });
          i = closeIndex + 1;
          continue;
        }
      }
      pushText(tokens, '*');
      i += 1;
      continue;
    }

    // 3. Link: [label](url) with strict http/https scheme whitelist
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen);
          const safeHref = label.trim().length > 0 ? parseSafeHttpUrl(rawUrl) : null;

          if (safeHref) {
            tokens.push({ type: 'link', label, href: safeHref });
            i = closeParen + 1;
            continue;
          }

          // Invalid scheme or empty label: emit entire construct safely as plain text.
          pushText(tokens, input.slice(i, closeParen + 1));
          i = closeParen + 1;
          continue;
        }
      }
      pushText(tokens, '[');
      i += 1;
      continue;
    }

    // 4. Consume plain text until next potential formatting delimiter.
    let next = i + 1;
    while (next < input.length && input[next] !== '*' && input[next] !== '[') {
      next += 1;
    }
    pushText(tokens, input.slice(i, next));
    i = next;
  }

  return tokens;
}
