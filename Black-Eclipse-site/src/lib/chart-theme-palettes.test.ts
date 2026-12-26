import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_PALETTE } from './chart-palette';
import {
  THEME_CHART_RAMPS,
  autoChartRampFromTheme,
  hexToHsl,
  hslToHex,
  resolveThemeChartPalette,
  themePresetId,
} from './chart-theme-palettes';
import { DEFAULT_ECLIPSE_THEME, THEME_PRESETS, normalizeTheme, type EclipseTheme } from './theme/tokens';

const HEX = /^#[0-9a-f]{6}$/i;

function customTheme(primary: string, scheme: 'dark' | 'light' = 'dark'): EclipseTheme {
  return normalizeTheme({
    ...DEFAULT_ECLIPSE_THEME,
    scheme,
    colors: { ...DEFAULT_ECLIPSE_THEME.colors, primary },
  });
}

describe('theme chart ramps', () => {
  it('ships a curated ramp for every theme preset', () => {
    for (const preset of THEME_PRESETS) {
      const ramp = THEME_CHART_RAMPS[preset.id];
      expect(ramp, `missing chart ramp for ${preset.id}`).toBeTruthy();
      expect(ramp.series).toHaveLength(6);
      expect(new Set(ramp.series.map((c) => c.toLowerCase())).size).toBe(6);
      for (const color of [...ramp.series, ramp.up, ramp.down]) {
        expect(color, `${preset.id}: ${color}`).toMatch(HEX);
      }
    }
  });

  it('resolves curated palettes for shipped presets and reports their id', () => {
    const eclipse = normalizeTheme(DEFAULT_ECLIPSE_THEME);
    expect(themePresetId(eclipse)).toBe('eclipse');
    const palette = resolveThemeChartPalette(eclipse);
    expect(palette.lines.primary).toBe('#a9d95c');
    expect(palette.lines.series[0]).toBe('#a9d95c');
    expect(palette.candles.up).toBe('#a8d95b');
    expect(palette.candles.down).toBe('#e07068');
    expect(palette.heatmap).toEqual(DEFAULT_CHART_PALETTE.heatmap);

    const mono = normalizeTheme(THEME_PRESETS.find((p) => p.id === 'mono')!.theme);
    expect(resolveThemeChartPalette(mono).candles.up).toBe('#d0d0d0');
    expect(resolveThemeChartPalette(mono).candles.down).toBe('#808080');

    const ocean = normalizeTheme(THEME_PRESETS.find((p) => p.id === 'ocean')!.theme);
    expect(resolveThemeChartPalette(ocean).lines.primary).toBe('#5da9d6');
  });

  it('auto-generates a quiet six-hue ramp for custom themes', () => {
    const ramp = autoChartRampFromTheme(customTheme('#00d0ff'));
    expect(new Set(ramp.series).size).toBe(6);
    for (const color of [...ramp.series, ramp.up, ramp.down]) expect(color).toMatch(HEX);
    // Chroma is capped: never neon even for a fully saturated brand color.
    for (const color of ramp.series) {
      expect(hexToHsl(color).s).toBeLessThanOrEqual(0.47);
    }
    expect(ramp.up).toBe('#6FB89E');
    expect(ramp.down).toBe('#D98585');

    const light = autoChartRampFromTheme(customTheme('#00d0ff', 'light'));
    expect(light.up).toBe('#3E8A5A');
    expect(light.down).toBe('#C25555');
  });

  it('round-trips HSL/hex helpers defensively', () => {
    expect(hslToHex(0, 1, 0.5).toLowerCase()).toBe('#ff0000');
    const { h, s, l } = hexToHsl('#5FB09A');
    expect(hslToHex(h, s, l).toLowerCase()).toBe('#5fb09a');
    expect(hexToHsl('not-a-color')).toEqual(hexToHsl('#888888'));
  });
});
