// ── Host context for the sandboxed app ───────────────────────────────────────
//
// Read from the live document and handed to `composeInteractiveDocument`. It is
// shared by the settled card and the streaming preview so both paint the same
// canvas: without `surface`, a frame that does not inherit the host's paint
// falls back to the browser's white canvas and shows a light gutter around an
// app that only paints an inner panel.

import type { InteractiveContext } from './document';

export function readHostInteractiveContext(): InteractiveContext {
  if (typeof document === 'undefined') return { theme: 'dark', surface: '#000000' };

  const root = document.documentElement;
  const theme = root.classList.contains('dark') ? 'dark' : 'light';

  let surface = '';
  try {
    surface = getComputedStyle(root).getPropertyValue('--background').trim();
  } catch {
    /* older webviews: fall back to the scheme colour */
  }

  return {
    theme,
    surface: surface || (theme === 'dark' ? '#000000' : '#ffffff'),
    reducedMotion:
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    locale: typeof navigator !== 'undefined' ? navigator.language : undefined,
  };
}
