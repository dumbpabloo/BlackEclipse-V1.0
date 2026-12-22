// ── Eclipse chart theme ───────────────────────────────────────────────────────
// ECharts paints to a canvas, so it cannot consume CSS custom properties
// directly. This pure table resolves the active Eclipse theme + the user's
// chart palette into the concrete colours the chart option builders use.
//
// One source for both the hand-built charts (`EclipseChart`) and the ML/quant
// option families, so an Intelligent UI chart matches the surrounding chrome
// in dark, light and custom presets and follows Settings › Charts immediately.

import { DEFAULT_CHART_PALETTE, type ChartPalette } from '@/lib/chart-palette';
import { DEFAULT_ECLIPSE_THEME, deriveThemeColors, type EclipseTheme } from '@/lib/theme/tokens';
import { withAlpha } from './apply-palette';

export interface EclipseChartTheme {
  text: string;
  mutedText: string;
  border: string;
  grid: string;
  axis: string;
  axisDim: string;
  reference: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  primary: string;
  selection: string;
  surface: string;
  background: string;
  up: string;
  down: string;
  neutral: string;
  series: string[];
  heatmap: [string, string, string];
}

function cleanPalette(palette: ChartPalette | null | undefined): ChartPalette {
  if (!palette) return DEFAULT_CHART_PALETTE;
  const series = palette.lines?.series?.filter(Boolean) ?? [];
  return {
    candles: {
      up: palette.candles?.up || DEFAULT_CHART_PALETTE.candles.up,
      down: palette.candles?.down || DEFAULT_CHART_PALETTE.candles.down,
      neutral: palette.candles?.neutral || DEFAULT_CHART_PALETTE.candles.neutral,
    },
    lines: {
      primary: palette.lines?.primary || DEFAULT_CHART_PALETTE.lines.primary,
      series: series.length > 0 ? series : DEFAULT_CHART_PALETTE.lines.series,
    },
    heatmap: {
      up: palette.heatmap?.up || DEFAULT_CHART_PALETTE.heatmap.up,
      mid: palette.heatmap?.mid || DEFAULT_CHART_PALETTE.heatmap.mid,
      down: palette.heatmap?.down || DEFAULT_CHART_PALETTE.heatmap.down,
    },
  };
}

export function buildEclipseChartTheme(
  theme: EclipseTheme = DEFAULT_ECLIPSE_THEME,
  palette?: ChartPalette | null,
): EclipseChartTheme {
  const colors = deriveThemeColors(theme.colors);
  const p = cleanPalette(palette);
  const light = theme.scheme === 'light';
  const series = p.lines.series.length > 0 ? p.lines.series : [p.lines.primary];
  return {
    text: colors.text,
    mutedText: colors.mutedForeground,
    border: colors.border,
    grid: withAlpha(colors.border, light ? 0.72 : 0.48),
    axis: colors.mutedForeground,
    axisDim: withAlpha(colors.mutedForeground, 0.82),
    reference: withAlpha(colors.mutedForeground, 0.55),
    tooltipBg: withAlpha(light ? colors.surface : colors.surface, light ? 0.96 : 0.94),
    tooltipBorder: withAlpha(colors.border, 0.95),
    tooltipText: colors.text,
    primary: colors.primary,
    selection: withAlpha(colors.primary, light ? 0.18 : 0.22),
    surface: colors.surface,
    background: colors.background,
    up: p.candles.up,
    down: p.candles.down,
    neutral: p.candles.neutral,
    series,
    heatmap: [p.heatmap.down, p.heatmap.mid, p.heatmap.up],
  };
}

export const DEFAULT_ECLIPSE_CHART_THEME: EclipseChartTheme = buildEclipseChartTheme(
  DEFAULT_ECLIPSE_THEME,
  DEFAULT_CHART_PALETTE,
);
