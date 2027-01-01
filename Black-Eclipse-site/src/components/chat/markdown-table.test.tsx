import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './markdown';

// Concept A (reference match): every column reads left-to-right, numbers
// included, in the same sans face. Numeric cells only add tabular figures;
// they are never right-aligned, switched to mono or sign-coloured.

describe('Markdown table layout (Concept A)', () => {
  it('keeps every column left-aligned and marks numeric cells as figures', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Metric | Value |\n| --- | --- |\n| Revenue | 1,234 |\n| Cost | 567 |'} />,
    );
    expect(out).toContain('<th scope="col">Metric</th>');
    expect(out).toContain('<th scope="col">Value</th>');
    expect(out).toMatch(/<td class="be-figure">1,234<\/td>/);
    expect(out).toMatch(/<td class="be-figure">567<\/td>/);
    expect(out).not.toContain('text-align:right');
  });

  it('leaves signed values neutral — no tone colour and no right alignment', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Metric | Change |\n| --- | --- |\n| Spot | +6.3% |\n| Fees | -5.4% |'} />,
    );
    expect(out).toMatch(/<td class="be-figure">\+6\.3%<\/td>/);
    expect(out).toMatch(/<td class="be-figure">-5\.4%<\/td>/);
    expect(out).not.toContain('be-tone-pos');
    expect(out).not.toContain('be-tone-neg');
    expect(out).not.toContain('be-num');
    expect(out).not.toContain('text-rose');
    expect(out).not.toContain('text-emerald');
  });

  it('wraps the table in the shared flat frame and horizontal scroller', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Metric | Value |\n| --- | --- |\n| Revenue | 1,234 |'} />,
    );
    expect(out).toContain('be-table-frame');
    expect(out).toContain('be-table-scroll');
    expect(out).toContain('min-w-[560px]');
    expect(out).not.toContain('glass-card-subtle');
  });
});
