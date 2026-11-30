import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HORIZONTAL_SPACING_PX,
  MAX_HORIZONTAL_SPACING_PX,
  MIN_HORIZONTAL_SPACING_PX,
  axisAtRightUnit,
  createWorld,
  goToLive,
  normalizeSpacing,
  panByPixels,
  percentToWorld,
  screenToBarIndex,
  screenToWorld,
  visibleWindow,
  worldToPercent,
  worldToScreen,
  zoomAroundScreen,
  zoomPercent,
} from './viewport';

describe('chart viewport', () => {
  it('clamps spacing to the readable range', () => {
    expect(normalizeSpacing(0)).toBe(MIN_HORIZONTAL_SPACING_PX);
    expect(normalizeSpacing(1e9)).toBe(MAX_HORIZONTAL_SPACING_PX);
    expect(normalizeSpacing(Number.NaN)).toBe(DEFAULT_HORIZONTAL_SPACING_PX);
    expect(createWorld(10, 3)).toEqual({ spacing: 10, offset: 3 });
  });

  it('derives the visible window from px-per-bar', () => {
    const world = createWorld(10, 0); // 10 px/bar, live edge
    const window = visibleWindow(world, 99, 500);
    // 500 px / 10 px = 50 bars, right edge at unit 99.
    expect(window.rightUnitFractional).toBe(99);
    expect(window.rightUnit).toBe(99);
    expect(window.leftUnit).toBe(50);
  });

  it('keeps the bar under the cursor fixed while zooming', () => {
    const world = createWorld(10, 0);
    const plotWidth = 500;
    const origin = 0;
    const currentRightUnit = 99;
    const cursor = 250;
    const beforeAxis = axisAtRightUnit(world, currentRightUnit);
    const unitUnderCursor = screenToWorld(beforeAxis, cursor, origin);

    const zoomed = zoomAroundScreen(world, currentRightUnit, cursor, origin, 12);
    const rightUnitAfter = currentRightUnit + (zoomed.offset - world.offset);
    const afterAxis = axisAtRightUnit(zoomed, rightUnitAfter);

    expect(screenToWorld(afterAxis, cursor, origin)).toBeCloseTo(unitUnderCursor, 6);
    expect(zoomed.spacing).toBeGreaterThan(world.spacing);
    expect(visibleWindow(zoomed, 99, plotWidth)).toBeDefined();
  });

  it('never leaves the spacing range when zooming hard', () => {
    const world = createWorld(10, 0);
    expect(zoomAroundScreen(world, 99, 250, 0, 10_000).spacing).toBe(MAX_HORIZONTAL_SPACING_PX);
    expect(zoomAroundScreen(world, 99, 250, 0, -10_000).spacing).toBe(MIN_HORIZONTAL_SPACING_PX);
  });

  it('pans in bar units and can return to the live edge', () => {
    const world = createWorld(10, 0);
    expect(panByPixels(world, 100).offset).toBe(-10); // drag right = back in time
    expect(goToLive(panByPixels(world, 100)).offset).toBe(0);
  });

  it('round-trips screen and world coordinates', () => {
    const axis = axisAtRightUnit(createWorld(8, 2), 50);
    const screen = worldToScreen(axis, 12.5, 7);
    expect(screenToWorld(axis, screen, 7)).toBeCloseTo(12.5, 9);
    expect(screenToBarIndex(axis, screen, 7)).toBeCloseTo(12, 9);
  });

  it('expresses the window as a dataZoom percentage', () => {
    // 100 bars, 10 px each, 500 px wide => 50 visible at the live edge.
    expect(zoomPercent(createWorld(10, 0), 500, 100)).toEqual({ start: 50, end: 100 });
    // Scrolled back 20 bars.
    expect(zoomPercent(createWorld(10, 20), 500, 100)).toEqual({ start: 30, end: 80 });
    expect(zoomPercent(createWorld(10, 0), 500, 0)).toEqual({ start: 0, end: 100 });
  });

  it('round-trips through the dataZoom percent bridge', () => {
    const world = createWorld(10, 0);
    const percent = worldToPercent(world, 100, 500);
    expect(percent).toEqual({ start: 50, end: 100 });
    const back = percentToWorld(percent.start, percent.end, 100, 500);
    expect(back.spacing).toBeCloseTo(world.spacing, 6);
    expect(back.offset).toBeCloseTo(world.offset, 6);

    // Scrolled back, the bridge keeps the same bar under the right edge.
    const scrolled = percentToWorld(30, 80, 100, 500);
    expect(scrolled.spacing).toBe(10);
    expect(scrolled.offset).toBe(20);
    expect(worldToPercent(scrolled, 100, 500)).toEqual({ start: 30, end: 80 });
  });

  it('degrades safely with no bars or no width', () => {
    expect(percentToWorld(0, 100, 0, 500).offset).toBe(0);
    expect(worldToPercent(createWorld(10, 0), 0, 500)).toEqual({ start: 0, end: 100 });
  });
});
