import { parseInline, parseMarkdown } from '../markdown';

describe('parseMarkdown', () => {
  test('returns no blocks for empty or blank input', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('  \n\n')).toEqual([]);
  });

  test('parses paragraphs and preserves line breaks', () => {
    expect(parseMarkdown('First line\nsecond line.\n\nNext paragraph.')).toEqual([
      {
        kind: 'paragraph',
        children: [
          { kind: 'text', text: 'First line' },
          { kind: 'break' },
          { kind: 'text', text: 'second line.' },
        ],
        gapAfter: true,
      },
      { kind: 'paragraph', children: [{ kind: 'text', text: 'Next paragraph.' }] },
    ]);
  });

  test('parses headings, rules, quotes and fenced code', () => {
    const source = [
      '## Synopsis',
      '> A quoted line',
      '---',
      '```ts',
      'const x = 1;',
      '```',
      'Tail text.',
    ].join('\n');

    expect(parseMarkdown(source)).toEqual([
      { kind: 'heading', level: 2, children: [{ kind: 'text', text: 'Synopsis' }] },
      { kind: 'quote', depth: 1, children: [{ kind: 'text', text: 'A quoted line' }] },
      { kind: 'rule' },
      { kind: 'code', text: 'const x = 1;' },
      { kind: 'paragraph', children: [{ kind: 'text', text: 'Tail text.' }] },
    ]);
  });

  test('parses unordered and ordered lists with nesting', () => {
    expect(parseMarkdown('- One\n  - Nested\n1. First\n2) Second')).toEqual([
      { kind: 'listItem', ordered: false, depth: 0, children: [{ kind: 'text', text: 'One' }] },
      { kind: 'listItem', ordered: false, depth: 1, children: [{ kind: 'text', text: 'Nested' }] },
      { kind: 'listItem', ordered: true, number: 1, depth: 0, children: [{ kind: 'text', text: 'First' }] },
      { kind: 'listItem', ordered: true, number: 2, depth: 0, children: [{ kind: 'text', text: 'Second' }] },
    ]);
  });

  test('leaves unclosed formatting as literal text', () => {
    expect(parseMarkdown('**unfinished and `code')).toEqual([
      { kind: 'paragraph', children: [{ kind: 'text', text: '**unfinished and `code' }] },
    ]);
  });
});

describe('parseInline', () => {
  test('parses emphasis, code and strikethrough', () => {
    expect(parseInline('**bold** *italic* ***both*** ~~gone~~ `code`')).toEqual([
      { kind: 'bold', children: [{ kind: 'text', text: 'bold' }] },
      { kind: 'text', text: ' ' },
      { kind: 'italic', children: [{ kind: 'text', text: 'italic' }] },
      { kind: 'text', text: ' ' },
      { kind: 'boldItalic', children: [{ kind: 'text', text: 'both' }] },
      { kind: 'text', text: ' ' },
      { kind: 'strike', children: [{ kind: 'text', text: 'gone' }] },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'code' },
    ]);
  });

  test('parses links, images, autolinks and bare URLs', () => {
    expect(parseInline('[site](https://example.test) ![cover](https://img.test/a.png)')).toEqual([
      {
        kind: 'link',
        url: 'https://example.test',
        children: [{ kind: 'text', text: 'site' }],
      },
      { kind: 'text', text: ' ' },
      { kind: 'image', alt: 'cover', url: 'https://img.test/a.png' },
    ]);

    expect(parseInline('See <https://example.test> and https://plain.test/page.')).toEqual([
      { kind: 'text', text: 'See ' },
      {
        kind: 'link',
        url: 'https://example.test',
        children: [{ kind: 'text', text: 'https://example.test' }],
      },
      { kind: 'text', text: ' and ' },
      {
        kind: 'link',
        url: 'https://plain.test/page',
        children: [{ kind: 'text', text: 'https://plain.test/page' }],
      },
      { kind: 'text', text: '.' },
    ]);
  });

  test('supports nested inline formatting inside links', () => {
    expect(parseInline('[**bold** link](https://example.test)')).toEqual([
      {
        kind: 'link',
        url: 'https://example.test',
        children: [
          { kind: 'bold', children: [{ kind: 'text', text: 'bold' }] },
          { kind: 'text', text: ' link' },
        ],
      },
    ]);
  });

  test('keeps underscores inside words and decodes entities', () => {
    expect(parseInline('snake_case_name &amp; &#169;')).toEqual([
      { kind: 'text', text: 'snake_case_name & \u00A9' },
    ]);
  });

  test('keeps runs of markers that have no partner', () => {
    for (const text of ['Part one *** part two', '★ ___ ★', 'Kill la Kill***', 'a ** b']) {
      expect(parseInline(text)).toEqual([{ kind: 'text', text }]);
    }
  });

  test('supports escaped markers', () => {
    expect(parseInline('\\*not italic\\* \\[not a link\\]')).toEqual([
      { kind: 'text', text: '*not italic* [not a link]' },
    ]);
  });
});
