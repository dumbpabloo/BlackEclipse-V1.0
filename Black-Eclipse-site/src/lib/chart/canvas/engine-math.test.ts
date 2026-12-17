import { describe, expect, it } from 'vitest';
import {
  formatPrice,
  niceStep,
  paddedDomain,
  percentValue,
  positionToValue,
  priceTicks,
  stepDecimals,
  valueToPosition,
} from './scales';
import { chooseTimeStep, floorToStep, formatTimeTick, timeTicks, DAY, HOUR } from './time-axis';
import { clampViewportOffset } from './geometry';
import {
  candleWidths,
  computeLayout,
  indexAtX,
  visibleIndices,
  xForIndex,
} from './geometry';

describe('price scale', () => {
  it('rounds raw steps onto 1/2/2.5/5 × 10^k', () => {
    expect(niceStep(0.37)).toBe(0.5);
    expect(niceStep(1.4)).toBe(2);
    expect(niceStep(23)).toBe(25);
    expect(niceStep(0)).toBe(1);
  });

  it('formats at the step precision', () => {
    expect(stepDecimals(0.01)).toBe(2);
    expect(stepDecimals(0.25)).toBe(2);
    expect(stepDecimals(5)).toBe(0);
    expect(formatPrice(1234.5678, 0.01)).toMatch(/1[,.]?234[.,]57/);
    expect(formatPrice(1234.5678, 5)).toMatch(/1[,.]?235/);
  });

  it('maps values to positions and back in linear mode', () => {
    const domain = { min: 90, max: 110, mode: 'linear' as const };
    expect(valueToPosition(domain, 110)).toBe(0);
    expect(valueToPosition(domain, 100)).toBeCloseTo(0.5, 9);
    expect(valueToPosition(domain, 90)).toBe(1);
    expect(positionToValue(domain, 0.25)).toBeCloseTo(105, 9);
  });

  it('rebases to percent from the first visible close', () => {
    expect(percentValue(110, 100)).toBeCloseTo(10, 9);
    const ticks = priceTicks({ min: 95, max: 110, mode: 'percent', base: 100 }, 4);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks[0].label).toContain('%');
  });

  it('pads a flat domain so the line is visible', () => {
    const padded = paddedDomain(100, 100);
    expect(padded.min).toBeLessThan(100);
    expect(padded.max).toBeGreaterThan(100);
  });
});

describe('time axis', () => {
  it('chooses a step that keeps labels apart', () => {
    // 1 hour across 800 px → ~10 labels → 10-minute steps.
    expect(chooseTimeStep(HOUR, 800, 74)).toBe(10 * 60_000);
    expect(chooseTimeStep(30 * DAY, 800)).toBeGreaterThanOrEqual(DAY);
  });

  it('floors to the step in UTC', () => {
    const time = Date.UTC(2026, 0, 2, 13, 47, 12);
    expect(floorToStep(time, HOUR)).toBe(Date.UTC(2026, 0, 2, 13, 0, 0));
    expect(floorToStep(time, DAY)).toBe(Date.UTC(2026, 0, 2));
  });

  it('produces ordered, non-empty, non-repeating labels', () => {
    const start = Date.UTC(2026, 0, 2, 9, 0, 0);
    const ticks = timeTicks(start, start + 6 * HOUR, { widthPx: 900 });
    expect(ticks.length).toBeGreaterThan(2);
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i].time).toBeGreaterThan(ticks[i - 1].time);
      expect(ticks[i].label).not.toBe(ticks[i - 1].label);
    }
  });

  it('labels a day boundary as a date', () => {
    const midnight = Date.UTC(2026, 0, 3);
    expect(formatTimeTick(midnight, DAY)).toBe('Jan 3');
    expect(formatTimeTick(midnight, 365 * DAY)).toBe('2026');
  });
});

describe('chart geometry', () => {
  const panes = [
    { id: 'main', type: 'main' as const, height: 0.66 },
    { id: 'volume', type: 'volume' as const, height: 0.14 },
    { id: 'ind-rsi', type: 'indicator' as const, indicatorId: 'rsi', height: 0.2 },
  ];

  it('stacks panes inside the plot area with gaps', () => {
    const layout = computeLayout(1000, 600, panes);
    expect(layout.panes).toHaveLength(3);
    const last = layout.panes[2];
    expect(last.y + last.height).toBeLessThanOrEqual(layout.plot.y + layout.plot.height + 0.001);
    const used = layout.panes.reduce((sum, pane) => sum + pane.height, 0);
    expect(used).toBeGreaterThan(layout.plot.height * 0.9);
  });

  it('lays out panes sharing a row side by side horizontally', () => {
    const horizontal = [
      { id: 'main', type: 'main' as const, height: 0.66 },
      { id: 'a', type: 'surface' as const, row: 'r1', width: 0.6, height: 0.2 },
      { id: 'b', type: 'surface' as const, row: 'r1', width: 0.4, height: 0.2 },
    ];
    const layout = computeLayout(1000, 600, horizontal);
    const a = layout.panes.find((p) => p.id === 'a')!;
    const b = layout.panes.find((p) => p.id === 'b')!;
    expect(a.y).toBeCloseTo(b.y, 6);
    expect(a.height).toBeCloseTo(b.height, 6);
    expect(a.x).toBeLessThan(b.x);
    expect(a.width / b.width).toBeCloseTo(0.6 / 0.4, 3);
    expect(a.width + b.width + layout.insets.gap).toBeCloseTo(layout.plot.width, 3);
  });

  it('places the newest bar at the right edge and maps back', () => {
    const plot = { x: 0, y: 0, width: 500, height: 300 };
    const spacing = 10;
    const x = xForIndex(99, 100, plot, spacing, 0);
    expect(x).toBeCloseTo(494, 6);
    expect(indexAtX(x, 100, plot, spacing, 0)).toBeCloseTo(99, 6);
  });

  it('finds the visible indices with a one-bar overscan', () => {
    const plot = { x: 0, y: 0, width: 200, height: 100 };
    const range = visibleIndices(100, plot, 10, 0);
    expect(range.last).toBe(99);
    expect(range.first).toBeLessThanOrEqual(80);
    expect(range.first).toBeGreaterThanOrEqual(78);
  });

  it('keeps a body at least one device pixel wide', () => {
    expect(candleWidths(0.6, 2).body).toBeGreaterThanOrEqual(1);
    expect(candleWidths(10, 1).body).toBeLessThanOrEqual(10);
    expect(candleWidths(10, 1).wick).toBe(1);
  });
});

describe('indexAtX offset', () => {
  const plot = { x: 0, y: 0, width: 1000, height: 400 };

  it('inverts xForIndex for a panned viewport', () => {
    expect(indexAtX(994, 100, plot, 10, -5)).toBeCloseTo(94, 6);
    expect(indexAtX(994, 100, plot, 10, 5)).toBeCloseTo(104, 6);
  });

  it('shows the right slice of history when scrolled back', () => {
    expect(visibleIndices(100, plot, 10, -50)).toEqual({ first: 0, last: 51 });
    expect(visibleIndices(100, plot, 10, 5)).toEqual({ first: 3, last: 99 });
  });
});

describe('clampViewportOffset', () => {
  it('never lets dragging left run the series off into blank future', () => {
    expect(clampViewportOffset(182, 90, 91)).toBe(9);
    expect(clampViewportOffset(182, 90, 5000)).toBe(9);
  });

  it('walks back through history and stops at a full screen', () => {
    expect(clampViewportOffset(182, 90, -91)).toBe(-91);
    expect(clampViewportOffset(182, 90, -5000)).toBe(-91);
  });

  it('pins the live edge when the whole series fits', () => {
    expect(clampViewportOffset(20, 90, -50)).toBe(0);
    expect(clampViewportOffset(0, 90, 5)).toBe(0);
  });
});
