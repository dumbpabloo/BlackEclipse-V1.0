// Chart surfaces follow the active app theme's CARD surface (not the page
// background, which would make the chart blend into the page): chart canvas =
// theme `surface`, text = theme `text`/muted ink.
import { deriveThemeColors, type EclipseTheme } from '@/lib/theme/tokens';

export interface ChartSurface {
  background: string;
  text: string;
  mutedText: string;
  border: string;
  dark: boolean;
}

export function chartSurface(theme: EclipseTheme): ChartSurface {
  const colors = deriveThemeColors(theme.colors);
  return {
    background: colors.surface,
    text: colors.text,
    mutedText: colors.mutedForeground,
    border: colors.border,
    dark: theme.scheme !== 'light',
  };
}
