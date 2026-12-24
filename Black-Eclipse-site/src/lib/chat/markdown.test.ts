import { describe, expect, it } from 'vitest';
import {
  collectLinks,
  extractHost,
  inlineText,
  isLinkOnly,
  isNegativeValue,
  isNumericText,
  isSourceHeading,
  isUnavailableText,
  parseInline,
  parseMarkdown,
  tableToTsv,
} from './markdown';

describe('parseMarkdown block parsing', () => {
  it('turns a plain paragraph into a paragraph block', () => {
    expect(parseMarkdown('hello world')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', value: 'hello world' }] },
    ]);
  });

  it('keeps blank lines from merging paragraphs', () => {
    const blocks = parseMarkdown('first\n\nsecond');
    expect(blocks).toHaveLength(2);
    expect(blocks.every((b) => b.type === 'paragraph')).toBe(true);
  });

  it('joins soft-wrapped paragraph lines with a newline', () => {
    const [block] = parseMarkdown('line one\nline two');
    expect(block.type).toBe('paragraph');
    expect(block.type === 'paragraph' && block.children[0]).toEqual({
      type: 'text',
      value: 'line one\nline two',
    });
  });

  it('parses ATX headings at every level', () => {
    const blocks = parseMarkdown('# One\n\n### Three');
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(blocks[1]).toMatchObject({ type: 'heading', level: 3 });
  });

  it('parses a fenced code block with a language tag and preserves its body', () => {
    const [block] = parseMarkdown('```ts\nconst x = 1;\n```');
    expect(block).toEqual({ type: 'code', language: 'ts', value: 'const x = 1;' });
  });

  it('renders an unterminated fence as code (streaming input)', () => {
    const [block] = parseMarkdown('```\nstill typing');
    expect(block).toEqual({ type: 'code', language: null, value: 'still typing' });
  });

  it('does not treat markdown inside a fence as blocks', () => {
    const [block] = parseMarkdown('```\n# not a heading\n- not a list\n```');
    expect(block.type).toBe('code');
  });

  it('parses unordered and ordered lists', () => {
    const [ul] = parseMarkdown('- a\n- b');
    expect(ul).toMatchObject({ type: 'list', ordered: false });
    expect(ul.type === 'list' && ul.items).toHaveLength(2);

    const [ol] = parseMarkdown('1. a\n2. b');
    expect(ol).toMatchObject({ type: 'list', ordered: true });
  });

  it('parses nested sub-lists, indented continuations, and non-1 ordered starts', () => {
    const [ol] = parseMarkdown(
      '1. First point\n   with continuation\n   - Sub A\n   - Sub B\n2. Second point',
    );
    expect(ol.type).toBe('list');
    if (ol.type !== 'list') return;
    expect(ol.ordered).toBe(true);
    expect(ol.items).toHaveLength(2);
    expect(inlineText(ol.items[0])).toBe('First point with continuation');
    expect(ol.sublists?.[0]).toHaveLength(1);
    expect(ol.sublists?.[0]?.[0]).toMatchObject({ type: 'list', ordered: false });

    const loose = parseMarkdown('1. First\n\n2. Second');
    expect(loose).toHaveLength(2);
    expect(loose[0]).toMatchObject({ type: 'list', ordered: true });
    expect(loose[1]).toMatchObject({ type: 'list', ordered: true, start: 2 });
  });

  it('keeps an indented flat list as siblings instead of nesting item 2 under item 1', () => {
    const blocks = parseMarkdown('  - Item A\n  - Item B\n  - Item C');
    expect(blocks).toHaveLength(1);
    const [ul] = blocks;
    expect(ul.type).toBe('list');
    if (ul.type !== 'list') return;
    expect(ul.items).toHaveLength(3);
    expect(ul.sublists).toBeUndefined();
    expect(ul.items.map(inlineText)).toEqual(['Item A', 'Item B', 'Item C']);

    const nested = parseMarkdown('  - Item A\n    - Child 1\n  - Item B');
    expect(nested).toHaveLength(1);
    const [outer] = nested;
    if (outer.type !== 'list') return;
    expect(outer.items.map(inlineText)).toEqual(['Item A', 'Item B']);
    expect(outer.sublists?.[0]?.[0]).toMatchObject({ type: 'list', ordered: false });
    expect(outer.sublists?.[1]).toBeUndefined();
  });

  it('parses blockquotes, including nested markdown', () => {
    const [block] = parseMarkdown('> **quoted**');
    expect(block.type).toBe('blockquote');
    expect(block.type === 'blockquote' && block.children[0].type).toBe('paragraph');
  });

  it('parses horizontal rules', () => {
    expect(parseMarkdown('---')).toEqual([{ type: 'hr' }]);
  });

  it('parses a pipe table with alignment and rows', () => {
    const [table] = parseMarkdown(
      '| Symbol | Price | Change |\n| :--- | ---: | :---: |\n| AAPL | 338 | +1.2% |\n| MSFT | 412 | -0.4% |',
    );
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.align).toEqual(['left', 'right', 'center']);
    expect(table.header).toHaveLength(3);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0][0]).toEqual([{ type: 'text', value: 'AAPL' }]);
  });

  it('parses a table without outer pipes and inline formatting in cells', () => {
    const [table] = parseMarkdown('Name | Qty\n--- | ---\n**Gold** | 3');
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.rows[0][0]).toEqual([
      { type: 'strong', children: [{ type: 'text', value: 'Gold' }] },
    ]);
  });

  it('does not mistake a paragraph with a pipe for a table', () => {
    const blocks = parseMarkdown('a | b');
    expect(blocks[0].type).toBe('paragraph');
  });

  it('honours escaped pipes inside table cells', () => {
    const [table] = parseMarkdown('| A |\n| --- |\n| x \\| y |');
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;
    expect(table.rows[0][0]).toEqual([{ type: 'text', value: 'x | y' }]);
  });
});

describe('parseInline', () => {
  it('parses bold, italic and strikethrough', () => {
    expect(parseInline('**bold**')).toEqual([
      { type: 'strong', children: [{ type: 'text', value: 'bold' }] },
    ]);
    expect(parseInline('*italic*')).toEqual([
      { type: 'em', children: [{ type: 'text', value: 'italic' }] },
    ]);
    expect(parseInline('~~gone~~')).toEqual([
      { type: 'del', children: [{ type: 'text', value: 'gone' }] },
    ]);
  });

  it('parses inline code without interpreting its contents', () => {
    expect(parseInline('`**x**`')).toEqual([{ type: 'code', value: '**x**' }]);
  });

  it('nests emphasis inside a code span boundary correctly', () => {
    expect(parseInline('**a `b` c**')).toEqual([
      {
        type: 'strong',
        children: [
          { type: 'text', value: 'a ' },
          { type: 'code', value: 'b' },
          { type: 'text', value: ' c' },
        ],
      },
    ]);
  });

  it('parses links and discards unsafe whitespace targets', () => {
    expect(parseInline('[site](https://example.com)')).toEqual([
      {
        type: 'link',
        href: 'https://example.com',
        children: [{ type: 'text', value: 'site' }],
      },
    ]);
    // A space in the destination is not a valid link, so it stays literal.
    expect(parseInline('[site](not a url)')).toEqual([
      { type: 'text', value: '[site](not a url)' },
    ]);
  });

  it('accepts a CommonMark link title after the destination', () => {
    expect(parseInline('[site](https://example.com "Example")')).toEqual([
      {
        type: 'link',
        href: 'https://example.com',
        children: [{ type: 'text', value: 'site' }],
      },
    ]);
  });

  it('gives a scheme-less web destination an https origin', () => {
    expect(parseInline('[Reuters](reuters.com/markets)')).toEqual([
      {
        type: 'link',
        href: 'https://reuters.com/markets',
        children: [{ type: 'text', value: 'Reuters' }],
      },
    ]);
    // An app-relative route is left alone.
    expect(parseInline('[Settings](/settings)')).toEqual([
      {
        type: 'link',
        href: '/settings',
        children: [{ type: 'text', value: 'Settings' }],
      },
    ]);
  });

  it('keeps nested parentheses inside a markdown link destination', () => {
    expect(parseInline('[Wiki](https://en.wikipedia.org/wiki/Black_(color))')).toEqual([
      {
        type: 'link',
        href: 'https://en.wikipedia.org/wiki/Black_(color)',
        children: [{ type: 'text', value: 'Wiki' }],
      },
    ]);
  });

  it('never turns a dangerous scheme into a link', () => {
    expect(parseInline('[x](javascript:alert(1))')).toEqual([
      { type: 'text', value: '[x](javascript:alert(1))' },
    ]);
  });

  it('autolinks bare URLs the model writes as plain text', () => {
    expect(parseInline('see https://example.com/report for detail')).toEqual([
      { type: 'text', value: 'see ' },
      {
        type: 'link',
        href: 'https://example.com/report',
        children: [{ type: 'text', value: 'https://example.com/report' }],
      },
      { type: 'text', value: ' for detail' },
    ]);
  });

  it('autolinks www hosts and keeps the display form', () => {
    expect(parseInline('www.sec.gov/edgar')).toEqual([
      {
        type: 'link',
        href: 'https://www.sec.gov/edgar',
        children: [{ type: 'text', value: 'www.sec.gov/edgar' }],
      },
    ]);
  });

  it('drops prose punctuation from a bare URL and balances brackets', () => {
    expect(parseInline('(https://example.com/a).')).toEqual([
      { type: 'text', value: '(' },
      {
        type: 'link',
        href: 'https://example.com/a',
        children: [{ type: 'text', value: 'https://example.com/a' }],
      },
      { type: 'text', value: ').' },
    ]);
    expect(parseInline('https://en.wikipedia.org/wiki/Black_(color)')).toEqual([
      {
        type: 'link',
        href: 'https://en.wikipedia.org/wiki/Black_(color)',
        children: [{ type: 'text', value: 'https://en.wikipedia.org/wiki/Black_(color)' }],
      },
    ]);
  });

  it('parses GFM angle autolinks', () => {
    expect(parseInline('<https://example.com/x>')).toEqual([
      {
        type: 'link',
        href: 'https://example.com/x',
        children: [{ type: 'text', value: 'https://example.com/x' }],
      },
    ]);
  });

  it('does not autolink a URL embedded inside a word', () => {
    expect(parseInline('foohttps://example.com')).toEqual([
      { type: 'text', value: 'foohttps://example.com' },
    ]);
  });

  it('treats a paragraph of only links as link-only (so it can render as cards)', () => {
    expect(isLinkOnly(parseInline('https://a.example · https://b.example'))).toBe(true);
    expect(isLinkOnly(parseInline('[SEC](https://sec.gov)'))).toBe(true);
    expect(isLinkOnly(parseInline('Read [SEC](https://sec.gov) now'))).toBe(false);
  });

  it('leaves an unterminated marker as literal text', () => {
    expect(parseInline('**unclosed')).toEqual([{ type: 'text', value: '**unclosed' }]);
    expect(parseInline('trailing **')).toEqual([{ type: 'text', value: 'trailing **' }]);
  });

  it('honours backslash escapes', () => {
    expect(parseInline('\\*not italic\\*')).toEqual([
      { type: 'text', value: '*not italic*' },
    ]);
  });
});

describe('copy helpers', () => {
  it('flattens inline markup to plain text', () => {
    expect(inlineText(parseInline('**bold** and `code` and [link](https://x.com)'))).toBe(
      'bold and code and link',
    );
  });

  it('serializes a table to tab-separated rows', () => {
    const [block] = parseMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
    if (block.type !== 'table') throw new Error('expected table');
    expect(tableToTsv(block.header, block.rows)).toBe('A\tB\n1\t2\n3\t4');
  });
});

describe('financial presentation helpers', () => {
  it('recognises numeric cells but not tickers or words', () => {
    expect(isNumericText('1,234.56')).toBe(true);
    expect(isNumericText('$1.2B')).toBe(true);
    expect(isNumericText('-3.4%')).toBe(true);
    expect(isNumericText('+3.4%')).toBe(true);
    expect(isNumericText('(12.5)')).toBe(true);
    expect(isNumericText('AAPL')).toBe(false);
    expect(isNumericText('Revenue')).toBe(false);
    expect(isNumericText('')).toBe(false);
  });

  it('detects negative values including accounting parentheses', () => {
    expect(isNegativeValue('-2.1')).toBe(true);
    expect(isNegativeValue('($40.5)')).toBe(true);
    expect(isNegativeValue('12.3')).toBe(false);
  });

  it('recognises explicit unavailable markers only', () => {
    expect(isUnavailableText('UNAVAILABLE')).toBe(true);
    expect(isUnavailableText('n/a')).toBe(true);
    expect(isUnavailableText('\u2014')).toBe(true);
    expect(isUnavailableText('12.3')).toBe(false);
    expect(isUnavailableText('Apple')).toBe(false);
  });

  it('recognises source/reference headings', () => {
    expect(isSourceHeading('Sources')).toBe(true);
    expect(isSourceHeading('References')).toBe(true);
    expect(isSourceHeading('Analysis')).toBe(false);
  });

  it('extracts a display host from a URL', () => {
    expect(extractHost('https://www.sec.gov/Archives/x')).toBe('sec.gov');
    expect(extractHost('not a url')).toBeNull();
  });

  it('collects links from an inline tree', () => {
    const links = collectLinks(parseInline('see [SEC filing](https://www.sec.gov/a) and [IR](https://ir.apple.com)'));
    expect(links).toEqual([
      { href: 'https://www.sec.gov/a', label: 'SEC filing' },
      { href: 'https://ir.apple.com', label: 'IR' },
    ]);
  });
});
