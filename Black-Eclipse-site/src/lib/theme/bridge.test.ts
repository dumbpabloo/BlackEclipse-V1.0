import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHART_PALETTE } from '@/lib/chart-palette';
import { THEME_PRESETS, DEFAULT_ECLIPSE_THEME, normalizeTheme } from '@/lib/theme/tokens';

const values = new Map<string, string>();
const storage = {
  getItem: vi.fn((name: string) => values.get(name) ?? null),
  setItem: vi.fn((name: string, value: string) => { values.set(name, value); }),
  removeItem: vi.fn((name: string) => { values.delete(name); }),
};

const ocean = () => THEME_PRESETS.find((p) => p.id === 'ocean')!.theme;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  values.clear();
  vi.stubGlobal('window', {
    localStorage: storage,
    addEventListener: vi.fn(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('chartPaletteFromTheme', () => {
  it('derives a curated ramp from a shipped theme preset', async () => {
    const { chartPaletteFromTheme } = await import('./bridge');
    const palette = chartPaletteFromTheme(normalizeTheme(ocean()));
    expect(palette.lines.primary).toBe('#5da9d6');
    expect(palette.lines.series[0]).toBe('#5da9d6');
    expect(palette.candles.up).toBe('#6fb89e');
    expect(palette.candles.down).toBe('#d27e86');
    // Not the old universal default.
    expect(palette.lines.series).not.toEqual(DEFAULT_CHART_PALETTE.lines.series);
  });

  it('auto-derives a quiet accent-anchored ramp for a custom theme', async () => {
    const { chartPaletteFromTheme } = await import('./bridge');
    const theme = normalizeTheme({
      ...DEFAULT_ECLIPSE_THEME,
      colors: { ...DEFAULT_ECLIPSE_THEME.colors, primary: '#00d0ff' },
    });
    const palette = chartPaletteFromTheme(theme);
    expect(palette.lines.series).toHaveLength(6);
    expect(palette.lines.primary).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(palette.lines.series).size).toBe(6);
    // Semantic softened direction pair, not the neon brand color.
    expect(palette.candles.up).toBe('#6fb89e');
    expect(palette.candles.down).toBe('#d98585');
  });
});

describe('preview + commit bridge', () => {
  it('previews the theme-derived palette without persisting', async () => {
    const { previewChartPaletteFromTheme, clearChartPalettePreview } = await import('./bridge');
    const { getChartPalette } = await import('@/lib/chart-palette-store');
    previewChartPaletteFromTheme(normalizeTheme(ocean()));
    expect(getChartPalette().lines.primary).toBe('#5da9d6');
    expect(storage.setItem).not.toHaveBeenCalled();
    clearChartPalettePreview();
    expect(getChartPalette().lines.primary).toBe(DEFAULT_CHART_PALETTE.lines.primary);
  });

  it('sync pushes the theme palette and follows the theme again', async () => {
    const { syncChartPaletteFromTheme } = await import('./bridge');
    const { useChartPaletteStore, getChartPalette } = await import('@/lib/chart-palette-store');
    useChartPaletteStore.getState().setSection('candles', { up: '#123456' });
    expect(useChartPaletteStore.getState().override).toBe(true);
    syncChartPaletteFromTheme(normalizeTheme(ocean()));
    expect(useChartPaletteStore.getState().override).toBe(false);
    expect(getChartPalette().lines.primary).toBe('#5da9d6');
    expect(storage.setItem).toHaveBeenCalled();
  });
});
