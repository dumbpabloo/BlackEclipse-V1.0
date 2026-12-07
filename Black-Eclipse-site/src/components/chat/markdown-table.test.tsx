import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './markdown';

// A table's alignment is per COLUMN, shared by the header and every body cell.
// It is inferred from the data (never from the model's `:---:` delimiter row,
// which models emit inconsistently), and unavailable markers do not vote.

describe('Markdown table alignment', () => {
  it('right-aligns a numeric column in both the header and the body', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Metric | Value |\n| --- | --- |\n| Revenue | 1,234 |\n| Cost | 567 |'} />,
    );
    expect(out).toMatch(/<th[^>]*style="text-align:left"[^>]*>Metric<\/th>/);
    expect(out).toMatch(/<th[^>]*style="text-align:right"[^>]*>Value<\/th>/);
    expect(out).toMatch(/<td[^>]*style="text-align:right"[^>]*>1,234<\/td>/);
  });

  it('ignores unavailable markers when deciding a column side', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Note |\n| --- |\n| 1,234 |\n| n/a |'} />,
    );
    // `n/a` is missing data, not prose, so the column is numeric -> right.
    expect(out).toMatch(/<td[^>]*style="text-align:right"[^>]*>1,234<\/td>/);
  });

  it('treats a signed percentage as numeric', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Change |\n| --- |\n| +1.2% |\n| -0.8% |'} />,
    );
    expect(out).toMatch(/<td[^>]*style="text-align:right"[^>]*>\+1.2%<\/td>/);
  });

  it('ignores the model GFM alignment and infers from the data', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Value |\n| :--- |\n| 1,234 |'} />,
    );
    // `:---` used to force left; inference is deterministic and wins now.
    expect(out).toMatch(/<th[^>]*style="text-align:right"[^>]*>Value<\/th>/);
    expect(out).toMatch(/<td[^>]*style="text-align:right"[^>]*>1,234<\/td>/);
  });

  it('keeps a mostly-text column on the left', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'| Label |\n| --- |\n| Alpha |\n| Beta |\n| 7 |'} />,
    );
    expect(out).toMatch(/<td[^>]*style="text-align:left"[^>]*>Alpha<\/td>/);
  });
});
