// ── Chart viewport: bars, pixels and the cursor ──────────────────────────────
// A percent `dataZoom` window cannot answer "how wide is a bar", which is what
// footprint text, profiles and axis ticks need. This module is the pure,
// framework-free transform described in docs/charting-and-orderflow.md §2.3:
// a visible window is derived from pixels-per-bar and a bar offset, and zoom is
// exponential around the cursor. It is intentionally separate from ECharts so
// the maths is testable and can drive any renderer.

export const DEFAULT_HORIZONTAL_SPACING_PX = 5;
export const MIN_HORIZONTAL_SPACING_PX = 2;
export const MAX_HORIZONTAL_SPACING_PX = 360;
export const ZOOM_SENSITIVITY = 30;
const BAR_CENTER_OFFSET_UNITS = 0.5;
const RIGHT_EDGE_INSET_PX = 1;

export interface HorizontalWorld {
  /** Pixels per bar. */
  spacing: number;
  /** Bars between the newest bar and the right edge (0 = pinned to live). */
  offset: number;
}

export interface WorldAxis {
  spacing: number;
  translation: number;
}

export interface VisibleWindow {
  /** First visible bar unit (floored). */
  leftUnit: number;
  /** Last visible bar unit (ceiled). */
  rightUnit: number;
  /** Fractional right edge in units, for sub-pixel placement. */
  rightUnitFractional: number;
}

export function normalizeSpacing(spacing: number): number {
  if (!Number.isFinite(spacing)) return DEFAULT_HORIZONTAL_SPACING_PX;
  return Math.min(MAX_HORIZONTAL_SPACING_PX, Math.max(MIN_HORIZONTAL_SPACING_PX, spacing));
}

export function createWorld(
  spacing = DEFAULT_HORIZONTAL_SPACING_PX,
  offset = 0
): HorizontalWorld {
  return { spacing: normalizeSpacing(spacing), offset };
}

/** Visible bar units for a plot width, anchored at the newest bar. */
export function visibleWindow(world: HorizontalWorld, dataMaxX: number, plotWidth: number): VisibleWindow {
  const span = normalizeSpacing(world.spacing);
  const visibleUnits = Math.max(1, plotWidth / span);
  const right = dataMaxX + world.offset;
  const left = right - visibleUnits + 1;
  return {
    leftUnit: Math.floor(left),
    rightUnit: Math.ceil(right),
    rightUnitFractional: right,
  };
}

/** World↔screen axis for a given right-edge unit. */
export function axisAtRightUnit(world: HorizontalWorld, rightUnit: number): WorldAxis {
  // The right edge sits half a bar past the last unit plus a 1 px inset, so the
  // live bar has a gutter and its centre never touches the axis.
  return {
    spacing: Math.max(Number.EPSILON, normalizeSpacing(world.spacing)),
    translation: -(rightUnit + BAR_CENTER_OFFSET_UNITS) * world.spacing - RIGHT_EDGE_INSET_PX,
  };
}

export function worldToScreen(axis: WorldAxis, world: number, origin: number): number {
  return origin + world * axis.spacing + axis.translation;
}

export function screenToWorld(axis: WorldAxis, screen: number, origin: number): number {
  return (screen - origin - axis.translation) / axis.spacing;
}

/** Bar index under the cursor (fractional). */
export function screenToBarIndex(axis: WorldAxis, screen: number, origin: number): number {
  return screenToWorld(axis, screen, origin) - BAR_CENTER_OFFSET_UNITS;
}

/**
 * Exponential zoom around the cursor. The bar under the cursor at
 * `cursorScreen` is invariant: the returned world keeps that screen position on
 * the same unit.
 */
export function zoomAroundScreen(
  world: HorizontalWorld,
  currentRightUnit: number,
  cursorScreen: number,
  origin: number,
  delta: number
): HorizontalWorld {
  const axis = axisAtRightUnit(world, currentRightUnit);
  const spacing = normalizeSpacing(world.spacing * Math.exp(delta / ZOOM_SENSITIVITY));
  const axisSpacing = Math.max(Number.EPSILON, spacing);
  const cursorWorld = screenToWorld(axis, cursorScreen, origin);
  const translation = cursorScreen - origin - cursorWorld * axisSpacing;
  const nextRightUnit =
    (-translation - RIGHT_EDGE_INSET_PX) / axisSpacing - BAR_CENTER_OFFSET_UNITS;
  return {
    spacing,
    offset: world.offset + nextRightUnit - currentRightUnit,
  };
}

/** Pan by a pixel delta (dragging right moves the view back in time). */
export function panByPixels(world: HorizontalWorld, dx: number): HorizontalWorld {
  const spacing = normalizeSpacing(world.spacing);
  return { spacing, offset: world.offset - dx / spacing };
}

/** Pin the view to the live edge, keeping the zoom level. */
export function goToLive(world: HorizontalWorld): HorizontalWorld {
  return { spacing: normalizeSpacing(world.spacing), offset: 0 };
}

/** Fraction of history visible, expressed the way `dataZoom` expects (0–100). */
export function zoomPercent(world: HorizontalWorld, plotWidth: number, barCount: number): {
  start: number;
  end: number;
} {
  if (barCount <= 0) return { start: 0, end: 100 };
  const visible = Math.min(barCount, Math.max(1, Math.round(plotWidth / normalizeSpacing(world.spacing))));
  const endBar = barCount - Math.max(0, Math.round(world.offset));
  const startBar = Math.max(0, endBar - visible);
  return {
    start: +((startBar / barCount) * 100).toFixed(2),
    end: +((endBar / barCount) * 100).toFixed(2),
  };
}

/** Time bucket → unit index (0 is the newest bar when `anchor` is its bucket). */
export function unitFromTime(timeMs: number, timeframeMs: number, anchorMs: number): number {
  if (!Number.isFinite(timeframeMs) || timeframeMs <= 0) return 0;
  return Math.floor((timeMs - anchorMs) / timeframeMs);
}

/** Unit index → bucket start time. */
export function timeFromUnit(unit: number, timeframeMs: number, anchorMs: number): number {
  return anchorMs + unit * timeframeMs;
}

/**
 * Rebuild the world from an ECharts `dataZoom` percentage window. The bridge
 * between the bar-unit model and the renderer: `end` is the bar under the right
 * edge, so `offset = barCount - endBar`.
 */
export function percentToWorld(
  startPercent: number,
  endPercent: number,
  barCount: number,
  plotWidth: number
): HorizontalWorld {
  const start = Math.max(0, Math.min(100, startPercent));
  const end = Math.max(start, Math.min(100, endPercent));
  if (barCount <= 0 || plotWidth <= 0) return createWorld(DEFAULT_HORIZONTAL_SPACING_PX, 0);
  const visibleBars = Math.max(1, ((end - start) / 100) * barCount);
  const spacing = normalizeSpacing(plotWidth / visibleBars);
  const endBar = (end / 100) * barCount;
  return { spacing, offset: barCount - endBar };
}

/**
 * The inverse bridge: a world → the percentage window `dataZoom` expects.
 * Uses the same definition as `zoomPercent`, so a round-trip is stable.
 */
export function worldToPercent(
  world: HorizontalWorld,
  barCount: number,
  plotWidth: number
): { start: number; end: number } {
  if (barCount <= 0 || plotWidth <= 0) return { start: 0, end: 100 };
  const visibleBars = Math.max(1, Math.min(barCount, plotWidth / normalizeSpacing(world.spacing)));
  const endBar = barCount - Math.max(0, Math.min(barCount, world.offset));
  const startBar = Math.max(0, endBar - visibleBars);
  return {
    start: +((startBar / barCount) * 100).toFixed(4),
    end: +((endBar / barCount) * 100).toFixed(4),
  };
}

