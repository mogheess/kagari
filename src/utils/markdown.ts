/**
 * Small Markdown parser for manga descriptions.
 *
 * Descriptions arrive as plain text from extensions, often with Markdown
 * formatting. We render them inside a single React Native `Text` so the
 * description can still collapse with `numberOfLines`, and so inline links work
 * without pulling in a full markdown-it based renderer.
 */

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'break' }
  | { kind: 'code'; text: string }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'boldItalic'; children: InlineToken[] }
  | { kind: 'strike'; children: InlineToken[] }
  | { kind: 'link'; url: string; children: InlineToken[] }
  | { kind: 'image'; alt: string; url: string };

/** `gapAfter`: the source left a blank line between this block and the next. */
export type MarkdownBlock = { gapAfter?: boolean } & (
  | { kind: 'heading'; level: number; children: InlineToken[] }
  | { kind: 'paragraph'; children: InlineToken[] }
  | {
      kind: 'listItem';
      ordered: boolean;
      number?: number;
      depth: number;
      children: InlineToken[];
    }
  | { kind: 'quote'; depth: number; children: InlineToken[] }
  | { kind: 'code'; text: string }
  | { kind: 'rule' }
);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function isEscapable(ch: string): boolean {
  return /[\\`*_{}[\]()#+\-.!~>|]/.test(ch);
}

function findClosingMarker(text: string, from: number, marker: string): number {
  let index = text.indexOf(marker, from);
  while (index !== -1) {
    if (text[index - 1] !== '\\' && index > from) return index;
    index = text.indexOf(marker, index + marker.length);
  }
  return -1;
}

function findSingleClosing(text: string, from: number, marker: string): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] !== marker) continue;
    if (i === from || text[i + 1] === marker) continue;
    if (text[i - 1] === ' ' || text[i - 1] === '\n') continue;
    if (
      marker === '_' &&
      /\w/.test(text[i - 1] ?? '') &&
      /\w/.test(text[i + 1] ?? '')
    ) {
      continue;
    }
    return i;
  }
  return -1;
}

function parseLinkAt(
  input: string,
  start: number,
): { url: string; children: InlineToken[]; end: number } | null {
  let depth = 0;
  let labelEnd = -1;
  for (let i = start; i < input.length; i += 1) {
    if (input[i] === '\\') {
      i += 1;
      continue;
    }
    if (input[i] === '[') depth += 1;
    else if (input[i] === ']') {
      depth -= 1;
      if (depth === 0) {
        labelEnd = i;
        break;
      }
    }
  }
  if (labelEnd === -1 || input[labelEnd + 1] !== '(') return null;

  let parens = 0;
  let destEnd = -1;
  for (let i = labelEnd + 1; i < input.length; i += 1) {
    if (input[i] === '\\') {
      i += 1;
      continue;
    }
    if (input[i] === '(') parens += 1;
    else if (input[i] === ')') {
      parens -= 1;
      if (parens === 0) {
        destEnd = i;
        break;
      }
    }
  }
  if (destEnd === -1) return null;

  const label = input.slice(start + 1, labelEnd);
  let dest = input.slice(labelEnd + 2, destEnd).trim();
  if (dest.startsWith('<')) {
    const end = dest.indexOf('>');
    if (end !== -1) dest = dest.slice(1, end).trim();
  } else {
    dest = dest.split(/\s+/)[0] ?? '';
  }
  if (!dest) return null;

  return {
    url: dest,
    children: parseInline(label),
    end: destEnd + 1,
  };
}

function plainText(tokens: InlineToken[]): string {
  return tokens
    .map(token => {
      switch (token.kind) {
        case 'text':
        case 'code':
          return token.text;
        case 'break':
          return ' ';
        case 'link':
          return plainText(token.children);
        case 'image':
          return token.alt;
        default:
          return plainText(token.children);
      }
    })
    .join('');
}

export function parseInline(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let text = '';

  const flush = () => {
    if (text) {
      tokens.push({ kind: 'text', text: decodeEntities(text) });
      text = '';
    }
  };

  let i = 0;
  while (i < input.length) {
    const ch = input[i];

    if (ch === '\\' && i + 1 < input.length && isEscapable(input[i + 1])) {
      text += input[i + 1];
      i += 2;
      continue;
    }

    if (ch === '\n') {
      flush();
      tokens.push({ kind: 'break' });
      i += 1;
      continue;
    }

    if (ch === '`') {
      let run = 1;
      while (input[i + run] === '`') run += 1;
      const fence = '`'.repeat(run);
      const close = input.indexOf(fence, i + run);
      if (close !== -1) {
        flush();
        let code = input.slice(i + run, close);
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        tokens.push({ kind: 'code', text: code });
        i = close + run;
        continue;
      }
    }

    if (ch === '!' && input[i + 1] === '[') {
      const parsed = parseLinkAt(input, i + 1);
      if (parsed) {
        flush();
        tokens.push({
          kind: 'image',
          alt: plainText(parsed.children),
          url: parsed.url,
        });
        i = parsed.end;
        continue;
      }
    }

    if (ch === '[') {
      const parsed = parseLinkAt(input, i);
      if (parsed) {
        flush();
        tokens.push({ kind: 'link', url: parsed.url, children: parsed.children });
        i = parsed.end;
        continue;
      }
    }

    if (ch === '<') {
      const match = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(input.slice(i));
      if (match) {
        flush();
        tokens.push({
          kind: 'link',
          url: match[1],
          children: [{ kind: 'text', text: match[1] }],
        });
        i += match[0].length;
        continue;
      }
    }

    if (
      (ch === 'h' || ch === 'H') &&
      (i === 0 || /[\s(]/.test(input[i - 1])) &&
      /^https?:\/\//i.test(input.slice(i))
    ) {
      const match = /^https?:\/\/[^\s<>()]+/i.exec(input.slice(i));
      if (match) {
        let url = match[0];
        let trailing = '';
        while (/[.,;:!?]$/.test(url)) {
          trailing = url.slice(-1) + trailing;
          url = url.slice(0, -1);
        }
        if (url.length > 'https://'.length) {
          flush();
          tokens.push({ kind: 'link', url, children: [{ kind: 'text', text: url }] });
          if (trailing) text += trailing;
          i += match[0].length;
          continue;
        }
      }
    }

    if (input.startsWith('***', i) || input.startsWith('___', i)) {
      const marker = input.slice(i, i + 3);
      const close = findClosingMarker(input, i + 3, marker);
      if (close !== -1) {
        flush();
        tokens.push({
          kind: 'boldItalic',
          children: parseInline(input.slice(i + 3, close)),
        });
        i = close + 3;
        continue;
      }
    }

    if (input.startsWith('**', i) || input.startsWith('__', i)) {
      const marker = input.slice(i, i + 2);
      const close = findClosingMarker(input, i + 2, marker);
      if (close !== -1) {
        flush();
        tokens.push({
          kind: 'bold',
          children: parseInline(input.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    if (input.startsWith('~~', i)) {
      const close = findClosingMarker(input, i + 2, '~~');
      if (close !== -1) {
        flush();
        tokens.push({
          kind: 'strike',
          children: parseInline(input.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const prev = input[i - 1] ?? '';
      const next = input[i + 1] ?? '';
      const intrawordUnderscore = ch === '_' && /\w/.test(prev) && /\w/.test(next);
      // A doubled marker that didn't close above is plain text ("★ *** ★").
      if (next && next !== ch && next !== ' ' && next !== '\n' && !intrawordUnderscore) {
        const close = findSingleClosing(input, i + 1, ch);
        if (close !== -1) {
          flush();
          tokens.push({
            kind: 'italic',
            children: parseInline(input.slice(i + 1, close)),
          });
          i = close + 1;
          continue;
        }
      }
    }

    text += ch;
    i += 1;
  }

  flush();
  return tokens;
}

function isRule(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function listMatch(
  line: string,
): { depth: number; ordered: boolean; number?: number; text: string } | null {
  const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
  if (!match) return null;
  const indent = match[1].replace(/\t/g, '    ').length;
  const marker = match[2];
  const ordered = /\d/.test(marker[0]);
  return {
    depth: Math.min(6, Math.floor(indent / 2)),
    ordered,
    number: ordered ? parseInt(marker, 10) : undefined,
    text: match[3],
  };
}

function quoteMatch(line: string): { depth: number; text: string } | null {
  const match = /^\s{0,3}(>+\s?)(.*)$/.exec(line);
  if (!match) return null;
  return {
    depth: (match[1].match(/>/g) ?? []).length,
    text: match[2],
  };
}

function isFenceClose(line: string, marker: string, length: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < length) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== marker) return false;
  }
  return true;
}

function startsBlock(line: string): boolean {
  return (
    /^\s*(```+|~~~+)/.test(line) ||
    /^\s{0,3}#{1,6}\s+/.test(line) ||
    isRule(line) ||
    listMatch(line) != null ||
    quoteMatch(line) != null
  );
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  if (!source) return [];
  const lines = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      const previous = blocks[blocks.length - 1];
      if (previous) previous.gapAfter = true;
      i += 1;
      continue;
    }

    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const markerLength = fence[1].length;
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length) {
        if (isFenceClose(lines[i], marker, markerLength)) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1].length,
        children: parseInline(heading[2]),
      });
      i += 1;
      continue;
    }

    if (isRule(line)) {
      blocks.push({ kind: 'rule' });
      i += 1;
      continue;
    }

    const list = listMatch(line);
    if (list) {
      const item: Extract<MarkdownBlock, { kind: 'listItem' }> = {
        kind: 'listItem',
        ordered: list.ordered,
        depth: list.depth,
        children: parseInline(list.text),
      };
      if (list.number != null) item.number = list.number;
      blocks.push(item);
      i += 1;
      continue;
    }

    const quote = quoteMatch(line);
    if (quote) {
      blocks.push({
        kind: 'quote',
        depth: quote.depth,
        children: parseInline(quote.text),
      });
      i += 1;
      continue;
    }

    const paragraphLines = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim() || startsBlock(next)) break;
      paragraphLines.push(next.trim());
      i += 1;
    }
    blocks.push({
      kind: 'paragraph',
      children: parseInline(paragraphLines.join('\n')),
    });
  }

  return blocks;
}
