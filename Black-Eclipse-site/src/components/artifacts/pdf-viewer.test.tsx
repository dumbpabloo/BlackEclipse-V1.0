// ─── PDF viewer shell (W12) ──────────────────────────────────────────────────
// The vitest environment is `node` (no jsdom), so the presentational shell is
// rendered with `react-dom/server`. Fetching/lazy-window logic is pure and
// covered in `src/lib/artifacts/pdf-viewer.test.ts`.

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { PdfViewerShell, type PdfViewerShellProps } from './pdf-viewer';
import type { PdfMeta } from '@/lib/artifacts/pdf-viewer';

function meta(pageCount: number): PdfMeta {
  return {
    pageCount,
    pages: Array.from({ length: pageCount }, (_, index) => ({ index, width: 612, height: 792 })),
    renderer: 'pypdfium2',
    textLayer: true,
  };
}

function render(overrides: Partial<PdfViewerShellProps> = {}): string {
  const props: PdfViewerShellProps = {
    artifactId: 'art_1',
    name: 'Q3-review.pdf',
    meta: meta(3),
    page: 1,
    zoom: 1,
    text: {
      page: 1,
      width: 612,
      height: 792,
      hasTextLayer: true,
      lines: [{ text: 'Revenue grew 12%.', x: 0.1, y: 0.2, w: 0.5, h: 0.03 }],
    },
    loading: false,
    error: null,
    selection: '',
    onPage: () => {},
    onZoom: () => {},
    onQuote: () => {},
    onSelection: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(<PdfViewerShell {...props} />);
}

describe('PdfViewerShell', () => {
  it('shows page navigation, zoom and the current page raster', () => {
    const html = render();
    expect(html).toContain('aria-label="Previous page"');
    expect(html).toContain('aria-label="Next page"');
    expect(html).toContain('aria-label="Page number"');
    expect(html).toContain('aria-label="Zoom out"');
    expect(html).toContain('aria-label="Zoom in"');
    expect(html).toContain('2 / 3');
    expect(html).toContain('100%');
    expect(html).toContain('/api/artifacts/art_1/pdf/pages/1?scale=1.40');
  });

  it('lays the page text out as selectable, positioned spans', () => {
    const html = render();
    expect(html).toContain('data-pdf-text-layer="1"');
    expect(html).toContain('Revenue grew 12%.');
    expect(html).toMatch(/left:10\.000%/);
    expect(html).toMatch(/top:20\.000%/);
    expect(html).toMatch(/width:50\.000%/);
  });

  it('offers the quote action only when there is a selection', () => {
    expect(render()).not.toContain('Quote in chat');
    expect(render({ selection: 'Revenue grew 12%.' })).toContain('Quote in chat');
  });

  it('renders a named error instead of a blank frame', () => {
    const html = render({
      meta: null,
      error: 'PDF_INVALID: the PDF could not be opened',
      text: null,
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain('PDF_INVALID');
    expect(html).not.toContain('<img');
  });

  it('adds a page rail for long documents and notes a missing text layer', () => {
    const html = render({ meta: { ...meta(200), textLayer: false }, page: 150 });
    expect(html).toContain('151 / 200');
    expect(html).toContain('>151<');
    expect(html).toContain('No text layer');
    expect(html).toContain('/pdf/pages/150?scale=1.40');
  });
});
