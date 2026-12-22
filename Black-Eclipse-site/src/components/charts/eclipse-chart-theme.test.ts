import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_PALETTE } from '@/lib/chart-palette';
import { DEFAULT_ECLIPSE_THEME, deriveThemeColors, THEME_PRESETS } from '@/lib/theme/tokens';
import { buildEclipseChartTheme, DEFAULT_ECLIPSE_CHART_THEME } from './eclipse-chart-theme';

describe('EclipseChart theme resolution', () => {
  it('uses the active theme ink, borders and chart palette', () => {
    const theme = buildEclipseChartTheme(
      {
        ...DEFAULT_ECLIPSE_THEME,
        colors: {
          ...DEFAULT_ECLIPSE_THEME.colors,
          primary: '#123456',
          accent: '#654321',
          background: '#0b0c0d',
          surface: '#151617',
          border: '#303234',
          text: '#f0f1f2',
          bullish: '#22aa66',
          bearish: '#dd3344',
        },
      },
      {
        candles: { up: '#00ff00', down: '#ff0000', neutral: '#999999' },
        lines: { primary: '#00aaff', series: ['#00aaff', '#ffaa00'] },
        heatmap: { up: '#00ff00', mid: '#222222', down: '#ff0000' },
      },
    );
    const derived = deriveThemeColors({
      ...DEFAULT_ECLIPSE_THEME.colors,
      primary: '#123456',
      accent: '#654321',
      background: '#0b0c0d',
      surface: '#151617',
      border: '#303234',
      text: '#f0f1f2',
    });
    expect(theme.text).toBe('#f0f1f2');
    expect(theme.mutedText).toBe(derived.mutedForeground);
    expect(theme.border).toBe('#303234');
    expect(theme.primary).toBe('#123456');
    expect(theme.series).toEqual(['#00aaff', '#ffaa00']);
    expect(theme.up).toBe('#00ff00');
    expect(theme.down).toBe('#ff0000');
    expect(theme.heatmap).toEqual(['#ff0000', '#222222', '#00ff00']);
  });

  it('resolves a light theme to light chrome instead of dark ink', () => {
    const light = THEME_PRESETS.find((preset) => preset.theme.scheme === 'light');
    expect(light).toBeDefined();
    const dark = buildEclipseChartTheme(DEFAULT_ECLIPSE_THEME, DEFAULT_CHART_PALETTE);
    const bright = buildEclipseChartTheme(light!.theme, DEFAULT_CHART_PALETTE);
    expect(bright.text).not.toBe(dark.text);
    expect(bright.tooltipBg).not.toBe(dark.tooltipBg);
    expect(bright.tooltipText).toBe(light!.theme.colors.text);
    expect(DEFAULT_ECLIPSE_CHART_THEME.series).toEqual(DEFAULT_CHART_PALETTE.lines.series);
  });
});
