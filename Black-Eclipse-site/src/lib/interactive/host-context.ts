// ── Host context for the sandboxed app ───────────────────────────────────────
//
// Read from the live document and handed to `composeInteractiveDocument`. It is
// shared by the settled card and the streaming preview so both paint the same
// canvas: the chat surface (not a raw page/black canvas) plus the active
// theme's tokens, exposed to the widget as `--eclipse-*` custom properties. The
// iframe cannot read the host's CSS (opaque origin), so the host resolves these
// values and pushes them over postMessage.

import type { InteractiveContext } from './document';

export interface InteractiveHostTokens {
  theme: 'dark' | 'light';
  card?: string;
  background?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
  cardForeground?: string;
  popover?: string;
  popoverForeground?: string;
  secondary?: string;
  secondaryForeground?: string;
  mutedSurface?: string;
  accentSurface?: string;
  accentSurfaceForeground?: string;
  primary?: string;
  primaryForeground?: string;
  destructive?: string;
  destructiveForeground?: string;
  input?: string;
  ring?: string;
  chart1?: string;
  chart2?: string;
  chart3?: string;
  chart4?: string;
  chart5?: string;
  radius?: string;
  fontSans?: string;
  fontMono?: string;
}

const FALLBACK = {
  dark: {
    surface: '#0c0c0e',
    foreground: '#f5f5f5',
    muted: '#a1a1aa',
    border: 'rgba(255, 255, 255, 0.14)',
    accent: '#b4ff42',
  },
  light: {
    surface: '#f2f2f4',
    foreground: '#18181b',
    muted: '#52525b',
    border: 'rgba(0, 0, 0, 0.12)',
    accent: '#3f6212',
  },
} as const;

const css = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

/**
 * Build the sandbox context from host CSS tokens. Pure so the mapping is
 * testable without a DOM.
 *
 * The surface mirrors the chat composer's tint (the card colour at ~55% over
 * the page background) and falls back to a per-scheme solid when a theme does
 * not expose both tokens. Every other token is optional and only forwarded
 * when the host defines it.
 */
export function buildInteractiveContext(tokens: InteractiveHostTokens): InteractiveContext {
  const theme = tokens.theme === 'light' ? 'light' : 'dark';
  const fallback = FALLBACK[theme];
  const card = css(tokens.card);
  const background = css(tokens.background);
  const surface =
    card && background
      ? `color-mix(in srgb, ${card} 55%, ${background})`
      : fallback.surface;
  const accent = css(tokens.accent) ?? css(tokens.primary) ?? fallback.accent;
  return {
    theme,
    surface,
    foreground: css(tokens.foreground) ?? fallback.foreground,
    muted: css(tokens.muted) ?? fallback.muted,
    border: css(tokens.border) ?? fallback.border,
    accent,
    ...pick('background', tokens.background),
    ...pick('card', tokens.card),
    ...pick('cardForeground', tokens.cardForeground),
    ...pick('popover', tokens.popover),
    ...pick('popoverForeground', tokens.popoverForeground),
    ...pick('secondary', tokens.secondary),
    ...pick('secondaryForeground', tokens.secondaryForeground),
    ...pick('mutedSurface', tokens.mutedSurface),
    ...pick('primary', tokens.primary ?? tokens.accent),
    ...pick('primaryForeground', tokens.primaryForeground),
    ...pick('accentSurface', tokens.accentSurface),
    ...pick('accentSurfaceForeground', tokens.accentSurfaceForeground),
    ...pick('destructive', tokens.destructive),
    ...pick('destructiveForeground', tokens.destructiveForeground),
    ...pick('input', tokens.input),
    ...pick('ring', tokens.ring),
    ...pick('chart1', tokens.chart1),
    ...pick('chart2', tokens.chart2),
    ...pick('chart3', tokens.chart3),
    ...pick('chart4', tokens.chart4),
    ...pick('chart5', tokens.chart5),
    ...pick('radius', tokens.radius),
    ...pick('fontSans', tokens.fontSans),
    ...pick('fontMono', tokens.fontMono),
  };
}

function pick<K extends string>(key: K, value: string | undefined): { readonly [P in K]?: string } {
  const trimmed = css(value);
  return trimmed ? ({ [key]: trimmed } as { readonly [P in K]?: string }) : {};
}

export function readHostInteractiveContext(): InteractiveContext {
  if (typeof document === 'undefined') {
    return buildInteractiveContext({ theme: 'dark' });
  }

  const root = document.documentElement;
  const theme = root.classList.contains('dark') ? 'dark' : 'light';

  let tokens: InteractiveHostTokens = { theme };
  try {
    const style = getComputedStyle(root);
    const read = (name: string) => style.getPropertyValue(name).trim() || undefined;
    tokens = {
      theme,
      card: read('--card'),
      background: read('--background'),
      foreground: read('--foreground'),
      muted: read('--muted-foreground'),
      border: read('--border'),
      accent: read('--primary'),
      cardForeground: read('--card-foreground'),
      popover: read('--popover'),
      popoverForeground: read('--popover-foreground'),
      secondary: read('--secondary'),
      secondaryForeground: read('--secondary-foreground'),
      mutedSurface: read('--muted'),
      accentSurface: read('--accent'),
      accentSurfaceForeground: read('--accent-foreground'),
      primary: read('--primary'),
      primaryForeground: read('--primary-foreground'),
      destructive: read('--destructive'),
      destructiveForeground: read('--destructive-foreground'),
      input: read('--input'),
      ring: read('--ring'),
      chart1: read('--chart-1'),
      chart2: read('--chart-2'),
      chart3: read('--chart-3'),
      chart4: read('--chart-4'),
      chart5: read('--chart-5'),
      radius: read('--radius'),
      fontSans: read('--font-sans'),
      fontMono: read('--font-mono'),
    };
  } catch {
    /* older webviews: use the per-scheme fallbacks */
  }

  return {
    ...buildInteractiveContext(tokens),
    reducedMotion:
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    locale: typeof navigator !== 'undefined' ? navigator.language : undefined,
  };
}
