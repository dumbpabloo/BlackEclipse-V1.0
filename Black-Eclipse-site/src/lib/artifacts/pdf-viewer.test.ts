import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampPage,
  clampZoom,
  lineStyle,
  nextPage,
  pageLabel,
  pageWindow,
  prevPage,
  quoteFromPdfSelection,
  rasterScale,
} from './pdf-viewer';
import { MAX_QUOTE_CHARS } from '@/lib/chat/quote';

describe('pdf viewer page arithmetic', () => {
  it('clamps pages into the document', () => {
    expect(clampPage(-5, 10)).toBe(0);
    expect(clampPage(10, 10)).toBe(9);
    expect(clampPage(3.9, 10)).toBe(3);
    expect(clampPage(2, 0)).toBe(0);
    expect(clampPage(Number.NaN, 10)).toBe(0);
  });

  it('moves without leaving the document', () => {
    expect(nextPage(0, 3)).toBe(1);
    expect(nextPage(2, 3)).toBe(2);
    expect(prevPage(0, 3)).toBe(0);
    expect(prevPage(2, 3)).toBe(1);
  });

  it('builds a clamped window for lazy loading', () => {
    expect(pageWindow(0, 200)).toEqual([0, 1]);
    expect(pageWindow(150, 200)).toEqual([149, 150, 151]);
    expect(pageWindow(199, 200)).toEqual([198, 199]);
    expect(pageWindow(0, 1)).toEqual([0]);
    expect(pageWindow(150, 200, 0)).toEqual([150]);
  });

  it('clamps and steps zoom, and bounds the raster request', () => {
    expect(clampZoom(0.1)).toBe(MIN_ZOOM);
    expect(clampZoom(9)).toBe(MAX_ZOOM);
    expect(clampZoom(1.37)).toBe(1.25);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(rasterScale(1)).toBe(1.4);
    expect(rasterScale(MAX_ZOOM)).toBe(3);
  });

  it('formats the page label and text-line percentages', () => {
    expect(pageLabel(0, 200)).toBe('1 / 200');
    expect(pageLabel(199, 200)).toBe('200 / 200');
    expect(pageLabel(-4, 0)).toBe('1 / 1');
    expect(lineStyle({ text: 'x', x: 0.1, y: 0.2, w: 0.5, h: 0.04 })).toEqual({
      left: '10.000%',
      top: '20.000%',
      width: '50.000%',
      height: '4.000%',
    });
    expect(lineStyle({ text: 'x', x: -1, y: 2, w: 5, h: 0.1 })).toEqual({
      left: '0.000%',
      top: '100.000%',
      width: '100.000%',
      height: '10.000%',
    });
  });
});

describe('quoting a PDF selection', () => {
  it('carries the page number and document name', () => {
    const quote = quoteFromPdfSelection('Revenue grew 12%.', {
      artifactId: 'art_1',
      name: 'Q3-review.pdf',
      page: 4,
    });
    expect(quote).not.toBeNull();
    expect(quote).toMatchObject({
      text: 'Revenue grew 12%.',
      messageId: 'artifact:art_1',
      role: 'assistant',
      author: 'Q3-review.pdf',
      source: 'Q3-review.pdf · p. 4',
    });
    expect(quote?.truncated).toBeUndefined();
  });

  it('returns null for whitespace and bounds long selections', () => {
    expect(
      quoteFromPdfSelection('   \n  ', { artifactId: 'a', name: 'n.pdf', page: 1 }),
    ).toBeNull();
    const long = quoteFromPdfSelection('x'.repeat(MAX_QUOTE_CHARS + 50), {
      artifactId: 'a',
      name: 'n.pdf',
      page: 150,
    });
    expect(long?.truncated).toBe(true);
    expect(long?.text.length).toBeLessThanOrEqual(MAX_QUOTE_CHARS + 1);
    expect(long?.source).toBe('n.pdf · p. 150');
  });
});
