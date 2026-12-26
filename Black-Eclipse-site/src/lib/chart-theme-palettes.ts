// ── Theme → chart palette ────────────────────────────────────────────────────
// Charts follow the active app theme by default. Every shipped theme preset
// owns a hand-tuned, low-chroma six-slot series ramp anchored to its brand hue
// (plus softened direction colors); a custom theme gets an accent-anchored
// ramp auto-generated from its `primary`. A manual chart palette chosen in
// Settings › Charts or a user-saved preset's custom chart palette still wins
// (see chart-palette-store's `override` flag).
//
// Keep the hex values in sync with python/harness/charts/theme.py
// (`THEME_CHART_PALETTES`) so the PNG/Plotly engine matches the browser when it
// is handed the palette. The browser palette is six slots; the engine cycles
// them like the default categorical palette does.

import { DEFAULT_CHART_PALETTE, normalizeChartPalette, type ChartPalette } from './chart-palette';
import { THEME_PRESETS, normalizeTheme, type EclipseTheme } from './theme/tokens';

export interface ThemeChartRamp {
  /** Six categorical series colors, softened away from neon. */
  series: readonly [string, string, string, string, string, string];
  up: string;
  down: string;
}

/** Curated ramps, keyed by shipped THEME_PRESETS id. */
export const THEME_CHART_RAMPS: Record<string, ThemeChartRamp> = {
  eclipse: {
    series: ['#A9D95C', '#5FB09A', '#6DA4CC', '#D9B25E', '#D68370', '#8E8FD6'],
    up: '#A8D95B', down: '#E07068',
  },
  'electric-blue': {
    series: ['#6FC7DB', '#6DA4CC', '#8E8FD6', '#5FB09A', '#D9B25E', '#D68370'],
    up: '#6FB89E', down: '#D98595',
  },
  midnight: {
    series: ['#8D92E0', '#6FA8C4', '#9B7FC4', '#D29A78', '#6FB39A', '#C98A9E'],
    up: '#6FB39A', down: '#C98A9E',
  },
  matrix: {
    series: ['#7FBF7A', '#5FAE8A', '#8FBF6A', '#4FA8A0', '#C9C27A', '#D9A86A'],
    up: '#7FBF7A', down: '#D9857E',
  },
  ocean: {
    series: ['#5DA9D6', '#4FB3B5', '#7C93CC', '#D9A86A', '#D27E86', '#7FBE9B'],
    up: '#6FB89E', down: '#D27E86',
  },
  solar: {
    series: ['#D9A94E', '#C98A56', '#B5765E', '#C9B06A', '#8FA37A', '#6E9CA6'],
    up: '#86A67C', down: '#C97A66',
  },
  crimson: {
    series: ['#D98595', '#8F88CC', '#6FA3B8', '#D2A36E', '#7FAE98', '#A88FC4'],
    up: '#7FAE98', down: '#D98595',
  },
  'crimson-moon': {
    series: ['#D9807E', '#C96E72', '#B5789A', '#D4A36E', '#8F8FB8', '#C9B06A'],
    up: '#C48A84', down: '#D9807E',
  },
  mono: {
    series: ['#E8E8E8', '#C4C4C4', '#A0A0A0', '#7E7E7E', '#5E5E5E', '#D2D2D2'],
    up: '#D0D0D0', down: '#808080',
  },
  crystal: {
    series: ['#7DA6D6', '#6FA0CE', '#8C93D6', '#6FB0B8', '#D4A36E', '#D28A9B'],
    up: '#6FB39A', down: '#D28A9B',
  },
  blueprint: {
    series: ['#5FA8D6', '#6DA4CC', '#7C93CC', '#6FB3B8', '#D9B25E', '#D68370'],
    up: '#6FB39A', down: '#D68370',
  },
  smoked: {
    series: ['#D9A44E', '#C98A56', '#B5765E', '#C9B06A', '#8FA37A', '#6E9CA6'],
    up: '#86A67C', down: '#C97A66',
  },
  bloomberg: {
    series: ['#E0A24A', '#5FA8D3', '#6FBF8F', '#D66F5C', '#C9C27A', '#8F8FD0'],
    up: '#6FBF8F', down: '#D66F5C',
  },
  bubudoll: {
    series: ['#E39CB8', '#D98FAE', '#C48FB8', '#A99CD0', '#7FB3C4', '#D9B27A'],
    up: '#8FB8A6', down: '#E3899F',
  },
  white: {
    series: ['#2F7D63', '#3F6FA8', '#9A6C2F', '#A34D5A', '#5F6FA6', '#4F8580'],
    up: '#3E8A5A', down: '#C25555',
  },
  paper: {
    series: ['#B4652A', '#3E7E8C', '#6B6FA8', '#6B7F3A', '#B5555A', '#8C6A9E'],
    up: '#3E8A5A', down: '#C25555',
  },
  snow: {
    series: ['#2F62A8', '#3F7FA8', '#5E6FA8', '#9A6C2F', '#A34D5A', '#4F8580'],
    up: '#3E8A5A', down: '#C25555',
  },
  ivory: {
    series: ['#B04A5E', '#8C5E8A', '#3F6FA8', '#9A6C2F', '#4F8580', '#6B6FA8'],
    up: '#3E8A5A', down: '#C25555',
  },
};

const NEUTRAL_CANDLE = '#8B94A3';

// Fixed harmony offsets (degrees) around the brand hue for custom themes.
const AUTO_HUE_OFFSETS = [0, 42, -38, 150, 88, -78] as const;
// Fixed low chroma so auto ramps stay quiet next to the theme's brand accent.
const AUTO_SATURATION = [0.40, 0.34, 0.33, 0.36, 0.34, 0.33] as const;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)
    ? hex.replace('#', '')
    : '888888';
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp01(s);
  const lig = clamp01(l);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0, g = 0, b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

/** Accent-anchored ramp for a custom theme (or any theme without a curated ramp). */
export function autoChartRampFromTheme(theme: EclipseTheme): ThemeChartRamp {
  const primary = theme.colors.primary;
  const { h, s } = hexToHsl(primary);
  const light = theme.scheme === 'light';
  // Keep the brand hue recognizable but pull chroma toward calm, readable levels;
  // saturated brands (pure lime, cyan) become softer, dull brands get a lift.
  const baseSat = Math.min(0.46, Math.max(0.26, s * 0.62));
  const baseL = light ? 0.43 : 0.67;
  const series = AUTO_HUE_OFFSETS.map((offset, i) => {
    const lightness = baseL + [0, 0.03, -0.03, 0.01, -0.01, 0.02][i];
    const saturation = Math.min(0.46, baseSat * (AUTO_SATURATION[i] / 0.36));
    return hslToHex(h + offset, saturation, lightness);
  }) as unknown as ThemeChartRamp['series'];
  return {
    series,
    up: light ? '#3E8A5A' : '#6FB89E',
    down: light ? '#C25555' : '#D98585',
  };
}

/** The shipped preset id whose normalized theme equals `theme`, else null. */
export function themePresetId(theme: EclipseTheme): string | null {
  const normalized = normalizeTheme(theme);
  for (const preset of THEME_PRESETS) {
    const candidate = normalizeTheme(preset.theme);
    if (JSON.stringify(candidate) === JSON.stringify(normalized)) return preset.id;
  }
  return null;
}

function paletteFromRamp(ramp: ThemeChartRamp): ChartPalette {
  return normalizeChartPalette({
    candles: { up: ramp.up, down: ramp.down, neutral: NEUTRAL_CANDLE },
    lines: { primary: ramp.series[0], series: [...ramp.series] },
    heatmap: { ...DEFAULT_CHART_PALETTE.heatmap },
  });
}

/** The chart palette a theme implies: curated for shipped presets, auto otherwise. */
export function resolveThemeChartPalette(theme: EclipseTheme): ChartPalette {
  const id = themePresetId(theme);
  const ramp = (id && THEME_CHART_RAMPS[id]) || autoChartRampFromTheme(theme);
  return paletteFromRamp(ramp);
}
