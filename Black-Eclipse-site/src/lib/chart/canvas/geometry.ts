// ── Canvas chart: geometry ───────────────────────────────────────────────────
// Pane rectangles and the bar↔pixel transform. Bars are laid out newest-first
// from the right edge with a px-per-bar spacing and a bar offset, the model
// proved by flowsurface (docs/charting-and-orderflow.md §2.3). Pure; the
// renderer only consumes these numbers.

import type { ChartPaneLayout } from '@/lib/chart/types';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaneRect extends Rect {
  id: string;
  type: ChartPaneLayout['type'];
  indicatorId?: string;
  toolId?: string;
  surface?: string;
  collapsed?: boolean;
}

export interface ChartInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
  gap: number;
}

export function chartInsets(compact = false): ChartInsets {
  return {
    left: compact ? 6 : 10,
    right: compact ? 52 : 66,
    top: compact ? 6 : 10,
    // Room for the time labels under the last pane.
    bottom: compact ? 16 : 22,
    gap: compact ? 4 : 7,
  };
}

export interface ChartLayout {
  width: number;
  height: number;
  plot: Rect;
  panes: PaneRect[];
  insets: ChartInsets;
}

/** Stack the panes inside the plot area using their height fractions. */
export function computeLayout(
  width: number,
  height: number,
  panes: ChartPaneLayout[],
  compact = false
): ChartLayout {
  const insets = chartInsets(compact);
  const plot: Rect = {
    x: insets.left,
    y: insets.top,
    width: Math.max(1, width - insets.left - insets.right),
    height: Math.max(1, height - insets.top - insets.bottom),
  };
  if (panes.length === 0) return { width, height, plot, panes: [], insets };

  // Panes that share a `row` id sit side by side; rows stack top to bottom.
  const rows: ChartPaneLayout[][] = [];
  const rowIndex = new Map<string, number>();
  for (const pane of panes) {
    const key = pane.row ?? `__pane_${pane.id}`;
    let index = rowIndex.get(key);
    if (index == null) {
      index = rows.length;
      rowIndex.set(key, index);
      rows.push([]);
    }
    rows[index].push(pane);
  }

  const totalGap = insets.gap * Math.max(0, rows.length - 1);
  const usable = Math.max(1, plot.height - totalGap);
  const rects: PaneRect[] = [];
  let y = plot.y;
  rows.forEach((row) => {
    const allCollapsed = row.every((pane) => pane.collapsed === true);
    const rowHeight = allCollapsed ? 22 : Math.max(1, usable * Math.max(...row.map((pane) => pane.height)));
    const gapX = insets.gap;
    const usableWidth = Math.max(1, plot.width - gapX * Math.max(0, row.length - 1));
    const weights = row.map((pane) => (pane.width != null && Number.isFinite(pane.width) && pane.width > 0 ? pane.width : 1));
    const weightSum = weights.reduce((sum, w) => sum + w, 0) || 1;
    let x = plot.x;
    row.forEach((pane, index) => {
      const cellWidth = Math.max(1, usableWidth * (weights[index] / weightSum));
      rects.push({
        id: pane.id,
        type: pane.type,
        indicatorId: pane.indicatorId,
        toolId: pane.toolId,
        surface: pane.surface,
        collapsed: pane.collapsed,
        x,
        y,
        width: cellWidth,
        height: rowHeight,
      });
      x += cellWidth + gapX;
    });
    y += rowHeight + insets.gap;
  });
  return { width, height, plot, panes: rects, insets };
}

/** Rightmost bar centre: one px inset so the wick never clips the axis. */
export function rightmostBarCenter(plot: Rect, spacing: number): number {
  return plot.x + plot.width - Math.max(1, spacing) / 2 - 1;
}

/** Screen x for a bar index. */
export function xForIndex(
  index: number,
  barCount: number,
  plot: Rect,
  spacing: number,
  offset: number
): number {
  const right = rightmostBarCenter(plot, spacing);
  return right - (barCount - 1 - index + offset) * spacing;
}

/** Nearest fractional bar index at a screen x (may be out of range). */
export function indexAtX(
  x: number,
  barCount: number,
  plot: Rect,
  spacing: number,
  offset: number
): number {
  const right = rightmostBarCenter(plot, spacing);
  // Inverse of xForIndex: right - (barCount - 1 - index + offset) * spacing.
  return barCount - 1 + offset - (right - x) / Math.max(1e-6, spacing);
}

/**
 * Bound the viewport offset. Positive offset is blank future; negative walks
 * back through history. A drag can never lose the series: only 10% future is
 * allowed and history stops when the oldest screen is full.
 */
export function clampViewportOffset(barCount: number, visible: number, offset: number): number {
  if (barCount <= 0) return 0;
  if (visible >= barCount) return 0;
  const history = Math.max(0, barCount - Math.ceil(visible) - 1);
  return Math.max(-history, Math.min(Math.floor(visible * 0.1), offset));
}

/** Inclusive visible index range for a plot and world. */
export function visibleIndices(
  barCount: number,
  plot: Rect,
  spacing: number,
  offset: number
): { first: number; last: number } {
  if (barCount <= 0) return { first: 0, last: -1 };
  const first = Math.max(0, Math.floor(indexAtX(plot.x, barCount, plot, spacing, offset)) - 1);
  const last = Math.min(barCount - 1, Math.ceil(indexAtX(plot.x + plot.width, barCount, plot, spacing, offset)) + 1);
  return { first, last };
}

/**
 * Candle body/wick px, snapped to whole device pixels. At very tight spacing
 * the body collapses to the wick width instead of vanishing.
 */
export function candleWidths(spacing: number, pixelRatio = 1): { body: number; wick: number } {
  const ratio = Math.max(1, pixelRatio);
  const wick = Math.max(1, Math.floor(ratio));
  const body = Math.min(
    Math.max(1, Math.floor(spacing * ratio)),
    Math.max(wick, Math.floor(spacing * 0.72 * ratio))
  );
  return { body, wick };
}

/** The bar offset that pins the view to the newest bar. */
export function liveOffset(): number {
  return 0;
}
