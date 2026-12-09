import { describe, expect, it } from 'vitest';
import {
  FOOTPRINT_MIN_TEXT_COLUMN_PX,
  cellIntensity,
  footprintColumnWidth,
  footprintTextPlan,
  formatFootprintValue,
  isImbalanced,
  layoutFootprintCell,
  shadingSteps,
} from './footprint-layout';

describe('footprint column width', () => {
  it('leaves a small gutter between bars and never goes below 2px', () => {
    expect(footprintColumnWidth(24)).toBe(21);
    expect(footprintColumnWidth(1)).toBe(2);
    expect(footprintColumnWidth(Number.NaN)).toBe(2);
  });
});

describe('footprint text plan (legibility gate)', () => {
  it('drops numbers below the minimum column width', () => {
    expect(footprintTextPlan(FOOTPRINT_MIN_TEXT_COLUMN_PX - 1, 1).showText).toBe(false);
    expect(footprintTextPlan(FOOTPRINT_MIN_TEXT_COLUMN_PX - 1, 1).fontPx).toBe(0);
  });

  it('shows a single compact value at the gate and both sides with room', () => {
    const narrow = footprintTextPlan(20, 1);
    expect(narrow.showText).toBe(true);
    expect(narrow.twoSided).toBe(false);
    expect(narrow.fontPx).toBeGreaterThanOrEqual(6);

    const wide = footprintTextPlan(40, 1);
    expect(wide.showText).toBe(true);
    expect(wide.twoSided).toBe(true);
    expect(wide.fontPx).toBeLessThanOrEqual(8);
  });

  it('widens the gate on a hi-dpi screen (15 device px per column)', () => {
    expect(footprintTextPlan(28, 2).showText).toBe(false);
    expect(footprintTextPlan(30, 2).showText).toBe(true);
  });
});

describe('compact footprint numbers', () => {
  it('matches the terminal scale', () => {
    expect(formatFootprintValue(0)).toBe('0');
    expect(formatFootprintValue(5)).toBe('5');
    expect(formatFootprintValue(12.5)).toBe('12.5');
    expect(formatFootprintValue(12.04)).toBe('12');
    expect(formatFootprintValue(150.4)).toBe('150');
    expect(formatFootprintValue(999)).toBe('999');
    expect(formatFootprintValue(1000)).toBe('1K');
    expect(formatFootprintValue(1500)).toBe('1.5K');
    expect(formatFootprintValue(2_500_000)).toBe('2.5M');
    expect(formatFootprintValue(1_250_000_000)).toBe('1.3B');
    expect(formatFootprintValue(Number.NaN)).toBe('-');
  });
});

describe('cell shading', () => {
  it('clamps steps into the terminal range', () => {
    expect(shadingSteps(undefined)).toBe(4);
    expect(shadingSteps(1)).toBe(2);
    expect(shadingSteps(20)).toBe(8);
  });

  it('quantises intensity upward so a non-zero cell is always visible', () => {
    expect(cellIntensity(0, 100, 4)).toBe(0);
    expect(cellIntensity(1, 1000, 4)).toBe(0.25);
    expect(cellIntensity(50, 100, 4)).toBe(0.5);
    expect(cellIntensity(100, 100, 4)).toBe(1);
    expect(cellIntensity(200, 100, 4)).toBe(1);
  });
});

describe('imbalance detection', () => {
  it('needs the ratio advantage and the volume floor', () => {
    expect(isImbalanced(120, 100, 10)).toBe(true);
    expect(isImbalanced(110, 100, 10)).toBe(true);
    expect(isImbalanced(109, 100, 10)).toBe(false);
    expect(isImbalanced(0, 0, 10)).toBe(false);

    expect(isImbalanced(120, 100, 10, 150)).toBe(false);
    expect(isImbalanced(200, 100, 10, 150)).toBe(true);
  });
});

describe('side layout', () => {
  it('scales the bar and marks the imbalance', () => {
    const text = footprintTextPlan(34, 1);
    const cell = layoutFootprintCell({
      value: 120,
      otherValue: 100,
      maxValue: 240,
      halfWidthPx: 15,
      text,
      side: 'ask',
      shadingSteps: 4,
    });
    expect(cell.widthPx).toBeGreaterThan(0);
    expect(cell.text).toBe('120');
    expect(cell.imbalanced).toBe(true);
    expect(cell.intensity).toBeCloseTo(0.5, 5);
  });

  it('only labels the ask side when there is not room for both', () => {
    const text = footprintTextPlan(20, 1);
    const bid = layoutFootprintCell({
      value: 80, otherValue: 20, maxValue: 100, halfWidthPx: 8, text, side: 'bid',
    });
    const ask = layoutFootprintCell({
      value: 80, otherValue: 20, maxValue: 100, halfWidthPx: 8, text, side: 'ask',
    });
    expect(bid.text).toBeNull();
    expect(ask.text).toBe('80');
  });
});
