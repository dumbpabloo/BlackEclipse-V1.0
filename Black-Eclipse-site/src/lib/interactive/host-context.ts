// ── Host context for the sandboxed app ───────────────────────────────────────
//
// Read from the live document and handed to `composeInteractiveDocument`. It is
// shared by the settled card and the streaming preview so both paint the same
// canvas: the chat surface (not a raw page/black canvas) plus the active
// theme's foreground/muted/border/accent, exposed to the widget as `--eclipse-*`
// custom properties. The iframe cannot read the host's CSS (opaque origin), so
// the host resolves these values and pushes them over postMessage.

import type { InteractiveContext } from './document';

export interface InteractiveHostTokens {
  theme: 'dark' | 'light';
  card?: string;
  background?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  accent?: string;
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
 * not expose both tokens.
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
  return {
    theme,
    surface,
    foreground: css(tokens.foreground) ?? fallback.foreground,
    muted: css(tokens.muted) ?? fallback.muted,
    border: css(tokens.border) ?? fallback.border,
    accent: css(tokens.accent) ?? fallback.accent,
  };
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
    tokens = {
      theme,
      card: style.getPropertyValue('--card'),
      background: style.getPropertyValue('--background'),
      foreground: style.getPropertyValue('--foreground'),
      muted: style.getPropertyValue('--muted-foreground'),
      border: style.getPropertyValue('--border'),
      accent: style.getPropertyValue('--primary'),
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
