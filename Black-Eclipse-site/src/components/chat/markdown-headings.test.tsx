import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './markdown';
import { HeadingBlock } from '@/components/response/blocks';
import { headingSizeClass } from '@/lib/chat/markdown';

// Headings must stay visibly distinct from prose at every level in BOTH the
// full Chat tab and the compact floating dock. Previously compact mode flattened
// every level to a single body-size class, so answers read as unstructured text.

const CONTENT = '# Title\n\n## Section\n\n### Detail\n\n#### Minor\n\nBody text.';

function headingTags(html: string, tag: string): string[] {
  return [...html.matchAll(new RegExp(`<${tag} class="([^"]*)"`, 'g'))].map((m) => m[1]);
}

describe('Markdown heading hierarchy', () => {
  it('renders real heading tags at every level', () => {
    const out = renderToStaticMarkup(<Markdown content={CONTENT} />);
    expect(out).toContain('<h1');
    expect(out).toContain('<h2');
    expect(out).toContain('<h3');
    expect(out).toContain('<h4');
  });

  it('gives h1-h4 distinct sizes in full mode', () => {
    const out = renderToStaticMarkup(<Markdown content={CONTENT} />);
    const sizes = [
      headingTags(out, 'h1')[0],
      headingTags(out, 'h2')[0],
      headingTags(out, 'h3')[0],
      headingTags(out, 'h4')[0],
    ];
    expect(new Set(sizes).size).toBe(4);
    expect(sizes[0]).toContain('text-2xl');
    expect(sizes[1]).toContain('text-xl');
    expect(sizes[2]).toContain('text-[17px]');
    expect(sizes[3]).toContain('text-[15px]');
  });

  it('keeps a descending hierarchy in compact mode instead of one flat size', () => {
    const out = renderToStaticMarkup(<Markdown content={CONTENT} compact />);
    const sizes = [
      headingTags(out, 'h1')[0],
      headingTags(out, 'h2')[0],
      headingTags(out, 'h3')[0],
      headingTags(out, 'h4')[0],
    ];
    expect(new Set(sizes).size).toBe(4);
    expect(sizes[0]).toContain('text-[18px]');
    expect(sizes[1]).toContain('text-[16px]');
    expect(sizes[2]).toContain('text-[14.5px]');
    expect(sizes[3]).toContain('text-[13.5px]');
  });

  it('promotes standalone bold section labels to real heading blocks', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'**What happened**\n\nThe delete failed.\n\n**Why it failed:**\n\nPermissions.'} />,
    );
    expect(out).toContain('<h3');
    expect(out).toContain('What happened');
    expect(out).toContain('Why it failed');
  });

  it('promotes short bold lead-in labels at the start of a paragraph', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'**The one rule.** Use the current state only.\n\n**Verdict:** AMD held up better.'} />,
    );
    expect(out).toContain('<h3');
    expect(out).toContain('The one rule');
    expect(out).toContain('Verdict');
    expect(out).not.toContain('<strong');
  });

  it('leaves a bold sentence inside prose as prose', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'**AMD beat NVDA over the six months.** Both fell less.'} />,
    );
    expect(out).not.toContain('<h3');
    expect(out).toContain('<strong');
  });

  it('keeps a source heading as a quiet label regardless of level', () => {
    const out = renderToStaticMarkup(<Markdown content={'## Sources\n\n- [SEC](https://sec.gov)'} />);
    const [cls] = headingTags(out, 'h2');
    expect(cls).toContain('text-muted-foreground/70');
  });

  it('renders nested sub-lists and preserves ordered list start numbering', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'1. First\n   - Detail A\n   - Detail B\n\n2. Second'} />,
    );
    expect(out).toContain('<ol');
    expect(out).toContain('<ul');
    expect(out).toContain('Detail A');
    expect(out).toContain('start="2"');
  });

  it('preserves nested sub-lists inside a link-only source list', () => {
    const out = renderToStaticMarkup(
      <Markdown
        content={'- [SEC Filing](https://www.sec.gov/edgar)\n  - Q3 10-Q note\n- [IR Page](https://ir.apple.com)'}
      />,
    );
    expect(out).toContain('SEC Filing');
    expect(out).toContain('Q3 10-Q note');
    expect(out).toContain('IR Page');
  });
});

describe('HeadingBlock hierarchy', () => {
  it('keeps distinct compact sizes in structured responses', () => {
    const html = [1, 2, 3, 4]
      .map((level) => renderToStaticMarkup(<HeadingBlock text={`H${level}`} level={level} compact />))
      .join('');
    const sizes = [1, 2, 3, 4].map((level) => headingTags(html, `h${level}`)[0]);
    expect(new Set(sizes).size).toBe(4);
    expect(sizes[0]).toContain('text-[18px]');
    expect(sizes[1]).toContain('text-[16px]');
    expect(sizes[2]).toContain('text-[14.5px]');
    expect(sizes[3]).toContain('text-[13.5px]');
  });

  it('maps levels to distinct size classes in full mode', () => {
    const sizes = [1, 2, 3, 4].map((level) => headingSizeClass(level, false));
    expect(new Set(sizes).size).toBe(4);
  });

  it('keeps structured headings margin-free so flex headers stay aligned', () => {
    const html = renderToStaticMarkup(<HeadingBlock text="Calculator" level={3} />);
    const cls = headingTags(html, 'h3')[0];
    expect(cls).toContain('text-[17px]');
    expect(cls).not.toMatch(/\bmt-/);
    const md = renderToStaticMarkup(<Markdown content={'## Section'} />);
    expect(headingTags(md, 'h2')[0]).toContain('mt-2');
  });
});
