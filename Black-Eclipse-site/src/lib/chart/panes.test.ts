import { describe, expect, it } from 'vitest';
import type { ChartPaneLayout } from '@/lib/chart/types';
import {
  MAX_PANE_HEIGHT,
  MIN_MAIN_PANE_HEIGHT,
  MIN_PANE_HEIGHT,
  clampPaneHeight,
  normalizePaneHeights,
  paneBoundaries,
} from './panes';

function pane(id: string, type: ChartPaneLayout['type'], height: number): ChartPaneLayout {
  return { id, type, height };
}

describe('pane geometry', () => {
  it('clamps a height into the readable band', () => {
    expect(clampPaneHeight(0.01)).toBe(MIN_PANE_HEIGHT);
    expect(clampPaneHeight(0.95)).toBe(MAX_PANE_HEIGHT);
    expect(clampPaneHeight(Number.NaN)).toBe(MIN_PANE_HEIGHT);
    expect(clampPaneHeight(0.2)).toBe(0.2);
  });

  it('derives the main pane from the auxiliary panes', () => {
    const normalized = normalizePaneHeights([
      pane('main', 'main', 0),
      pane('volume', 'volume', 0.14),
      pane('ind-vwap', 'indicator', 0.2),
    ]);
    expect(normalized.map((p) => p.id)).toEqual(['main', 'volume', 'ind-vwap']);
    expect(normalized[1].height).toBe(0.14);
    expect(normalized[2].height).toBe(0.2);
    expect(normalized[0].height).toBeCloseTo(0.66, 9);
  });

  it('scales auxiliary panes so the main pane keeps its floor', () => {
    const normalized = normalizePaneHeights([
      pane('main', 'main', 0),
      pane('a', 'indicator', 0.6),
      pane('b', 'indicator', 0.6),
      pane('c', 'indicator', 0.6),
    ]);
    const aux = normalized.slice(1).reduce((sum, p) => sum + p.height, 0);
    expect(normalized[0].height).toBeGreaterThanOrEqual(MIN_MAIN_PANE_HEIGHT - 1e-9);
    expect(aux).toBeCloseTo(1 - normalized[0].height, 9);
    expect(aux).toBeLessThanOrEqual(1 - MIN_MAIN_PANE_HEIGHT + 1e-9);
  });

  it('places one boundary above each auxiliary pane', () => {
    const boundaries = paneBoundaries(
      [pane('main', 'main', 0.6), pane('volume', 'volume', 0.14), pane('ind', 'indicator', 0.26)],
      { compact: false }
    );
    expect(boundaries.map((b) => b.pane.id)).toEqual(['volume', 'ind']);
    // Main occupies 60% of the 91% plot band, starting at the 3% top margin.
    expect(boundaries[0].top).toBeCloseTo(0.03 + 0.91 * 0.6, 9);
    expect(boundaries[1].top).toBeCloseTo(0.03 + 0.91 * 0.74, 9);
    expect(boundaries[1].top).toBeLessThan(1);
  });

  it('has no boundaries for a single pane', () => {
    expect(paneBoundaries([pane('main', 'main', 1)])).toEqual([]);
  });
});
