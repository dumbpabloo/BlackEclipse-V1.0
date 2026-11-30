// ── Canvas chart: theme ──────────────────────────────────────────────────────
// Canvas cannot read CSS custom properties, so the palette is resolved once per
// render from the document scheme + the user's chart palette. The surface stays
// transparent so the frosted card shows through, exactly like the ECharts chart.

import { getChartPalette } from '@/lib/chart-palette-store';
import type { ChartPalette } from '@/lib/chart-palette';

export interface CanvasTheme {
  dark: boolean;
  up: string;
  down: string;
  neutral: string;
  line: string;
  series: string[];
  grid: string;
  gridMajor: string;
  axis: string;
  axisDim: string;
  text: string;
  textDim: string;
  crosshair: string;
  tooltipBg: string;
  tooltipText: string;
  volumeAlpha: number;
  font: string;
}

const DARK = {
  grid: 'rgba(255,255,255,0.045)',
  gridMajor: 'rgba(255,255,255,0.09)',
  axis: 'rgba(161,161,170,0.85)',
  axisDim: 'rgba(161,161,170,0.45)',
  text: '#e4e4e7',
  textDim: 'rgba(228,228,231,0.62)',
  crosshair: 'rgba(228,228,231,0.42)',
  tooltipBg: 'rgba(18,18,20,0.82)',
  tooltipText: '#f4f4f5',
};

const LIGHT = {
  grid: 'rgba(0,0,0,0.055)',
  gridMajor: 'rgba(0,0,0,0.10)',
  axis: 'rgba(63,63,70,0.82)',
  axisDim: 'rgba(63,63,70,0.45)',
  text: '#18181b',
  textDim: 'rgba(24,24,27,0.6)',
  crosshair: 'rgba(24,24,27,0.4)',
  tooltipBg: 'rgba(255,255,255,0.9)',
  tooltipText: '#18181b',
};

export function canvasTheme(palette: ChartPalette = getChartPalette()): CanvasTheme {
  const dark = typeof document === 'undefined' || document.documentElement.classList.contains('dark');
  const base = dark ? DARK : LIGHT;
  return {
    dark,
    up: palette.candles.up,
    down: palette.candles.down,
    neutral: palette.candles.neutral,
    line: palette.lines.primary,
    series: palette.lines.series,
    volumeAlpha: dark ? 0.5 : 0.45,
    font: '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    ...base,
  };
}
