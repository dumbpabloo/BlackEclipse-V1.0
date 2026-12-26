// ── Theme → chart palette bridge ─────────────────────────────────────────────
// Charts FOLLOW the active app theme by default: shipped presets get curated
// ramps (`chart-theme-palettes.ts`), custom themes get an accent-anchored ramp.
// An explicit chart palette chosen in Settings › Charts (or a user preset that
// carries a custom chart palette) still wins — see the chart palette store's
// `override` flag.
//
// These helpers are the single seam the customization flow calls; theme
// previews overlay the draft theme's derived palette without persisting it.

'use client';

import { normalizeChartPalette, type ChartPalette } from '@/lib/chart-palette';
import { useChartPaletteStore } from '@/lib/chart-palette-store';
import { resolveThemeChartPalette } from '@/lib/chart-theme-palettes';
import type { EclipseTheme } from './tokens';

/** The chart palette a theme implies: curated for shipped presets, else derived. */
export function chartPaletteFromTheme(
  theme: EclipseTheme,
  _base: ChartPalette = normalizeChartPalette(null),
): ChartPalette {
  return normalizeChartPalette(resolveThemeChartPalette(theme));
}

/** Persist the theme's palette as the active palette and follow the theme again. */
export function syncChartPaletteFromTheme(theme: EclipseTheme): void {
  const store = useChartPaletteStore.getState();
  store.setThemePalette(chartPaletteFromTheme(theme));
  store.followTheme();
}

/**
 * Show the chart palette a draft theme implies WITHOUT persisting it — used by
 * the live / full-screen theme preview so charts and market heatmaps recolor as
 * the user edits, then revert on discard.
 */
export function previewChartPaletteFromTheme(theme: EclipseTheme): void {
  useChartPaletteStore.getState().setPreview(chartPaletteFromTheme(theme));
}

/** Drop the preview overlay, restoring the saved chart palette. */
export function clearChartPalettePreview(): void {
  useChartPaletteStore.getState().setPreview(null);
}
