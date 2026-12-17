// ── Pane geometry ────────────────────────────────────────────────────────────
// The vertical pane stack (price, volume, indicator panes) as pure geometry:
// height clamps shared by the provider and the splitter UI, and the boundary
// positions the splitters sit on. A full binary split tree (horizontal splits
// for multi-chart) is C4; until a second column exists this stack is the whole
// layout, so the numbers live here and are tested once.

import type { ChartPaneLayout } from '@/lib/chart/types';

/** Minimum height of an auxiliary pane (a footprint row must stay readable). */
export const MIN_PANE_HEIGHT = 0.08;
/** Maximum height of an auxiliary pane; the main pane keeps the majority. */
export const MAX_PANE_HEIGHT = 0.6;
/** The main pane never shrinks below this share of the plot. */
export const MIN_MAIN_PANE_HEIGHT = 0.4;

/** Clamp a user-driven pane height into the allowed band. */
export function clampPaneHeight(height: number): number {
  if (!Number.isFinite(height)) return MIN_PANE_HEIGHT;
  return Math.min(MAX_PANE_HEIGHT, Math.max(MIN_PANE_HEIGHT, height));
}

/**
 * Normalize a pane list: aux panes are clamped, then scaled down proportionally
 * when they would squeeze the main pane below its floor. Returns fresh objects.
 */
export function normalizePaneHeights(panes: ChartPaneLayout[]): ChartPaneLayout[] {
  if (panes.length === 0) return [];
  const [main, ...rest] = panes;
  const aux = rest.map((pane) => ({ ...pane, height: clampPaneHeight(pane.height) }));
  // Side-by-side panes in one horizontal row share a single height budget.
  const rowGroups = new Map<string, ChartPaneLayout[]>();
  for (const pane of aux) {
    const key = pane.row ?? `__pane_${pane.id}`;
    const group = rowGroups.get(key) ?? [];
    group.push(pane);
    rowGroups.set(key, group);
  }
  const groups = [...rowGroups.values()];
  const fixed = groups.reduce((sum, group) => sum + Math.max(...group.map((pane) => pane.height)), 0);
  if (fixed > 1 - MIN_MAIN_PANE_HEIGHT && fixed > 0) {
    const scale = (1 - MIN_MAIN_PANE_HEIGHT) / fixed;
    for (const group of groups) for (const pane of group) pane.height *= scale;
  }
  const used = groups.reduce((sum, group) => sum + Math.max(...group.map((pane) => pane.height)), 0);
  return [{ ...main, height: Math.max(MIN_MAIN_PANE_HEIGHT, 1 - used) }, ...aux];
}

export interface PaneBoundary {
  /** The pane BELOW this boundary (the one a drag resizes). */
  pane: ChartPaneLayout;
  /** Top of the boundary as a fraction of the chart container. */
  top: number;
}

/**
 * Boundary positions for the drag handles. The chart leaves a small top margin
 * and reserves the bottom for the zoom slider, so the panes occupy the band in
 * between. Only auxiliary panes get a handle (the main pane is derived).
 */
export function paneBoundaries(
  panes: ChartPaneLayout[],
  options: { compact?: boolean } = {}
): PaneBoundary[] {
  if (panes.length < 2) return [];
  const normalized = normalizePaneHeights(panes);
  const topMargin = 0.03;
  const bottomMargin = options.compact ? 0.02 : 0.06;
  const available = 1 - topMargin - bottomMargin;
  let cumulative = normalized[0].height;
  const out: PaneBoundary[] = [];
  for (const pane of normalized.slice(1)) {
    out.push({ pane, top: topMargin + available * cumulative });
    cumulative += pane.height;
  }
  return out;
}
