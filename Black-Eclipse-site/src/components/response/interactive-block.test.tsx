import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { InteractiveBlock } from './interactive-block';

const block = {
  type: 'interactive' as const,
  title: '3-candle swing pivots',
  description: 'Long description that should not render inline.',
  caption: 'Illustrative (simulated) OHLC series, 14 bars.',
  height: 360,
  html: '<svg viewBox="0 0 100 40"><rect width="100" height="40"/></svg>',
  provenance: 'illustrative' as const,
};

describe('InteractiveBlock inline chrome', () => {
  it('renders a bare stage: no card frame, header, description or caption', () => {
    const html = renderToStaticMarkup(<InteractiveBlock block={block} />);
    expect(html).not.toContain('glass-card-subtle');
    expect(html).not.toContain('<header');
    expect(html).not.toContain('Long description that should not render inline.');
    expect(html).not.toContain('Illustrative (simulated) OHLC series, 14 bars.');
    expect(html).not.toMatch(/<section[^>]*class="[^"]*border/);
    // The block is still labelled for accessibility and keeps its controls.
    expect(html).toContain('aria-label="3-candle swing pivots"');
    expect(html).toContain('aria-label="Reload the app"');
    expect(html).toContain('aria-label="Edit source"');
    expect(html).toContain('aria-label="Download the app as HTML"');
    expect(html).toContain('aria-label="Copy a share link"');
    expect(html).toContain('aria-label="Open full page"');
  });

  it('keeps only the minimal illustrative label for simulated data', () => {
    const html = renderToStaticMarkup(<InteractiveBlock block={block} />);
    expect(html.match(/>Illustrative</g) ?? []).toHaveLength(1);
  });
});
