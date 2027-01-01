import { describe, expect, it } from 'vitest';
import { DEFAULT_ECLIPSE_THEME, normalizeTheme } from '@/lib/theme/tokens';
import { chartSurface } from './chart-surface';

describe('chartSurface', () => {
  it('uses the theme card surface and text colours for dark themes', () => {
    const surface = chartSurface(DEFAULT_ECLIPSE_THEME);
    expect(surface.background).toBe(DEFAULT_ECLIPSE_THEME.colors.surface);
    expect(surface.background).not.toBe(DEFAULT_ECLIPSE_THEME.colors.background);
    expect(surface.text).toBe(DEFAULT_ECLIPSE_THEME.colors.text);
    expect(surface.dark).toBe(true);
  });

  it('uses the theme card surface and text colours for light themes', () => {
    const light = normalizeTheme({
      scheme: 'light',
      colors: { background: '#f6f6f7', surface: '#ffffff', text: '#18181b' },
    });
    const surface = chartSurface(light);
    expect(surface.background).toBe('#ffffff');
    expect(surface.text).toBe('#18181b');
    expect(surface.dark).toBe(false);
  });
});
