/**
 * Theme fragment serializer & live host-context sync for `EclipseVisualFrame`.
 */

export interface VisualThemePayload {
  theme: 'dark' | 'light';
  tokens: Record<string, string>;
  reducedMotion?: boolean;
  locale?: string;
  /** Per-mount token the sandbox echoes in postMessage so a navigated frame is ignored. */
  nonce?: string;
}

const FORWARDED_VARS = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--border',
  '--primary',
  '--primary-foreground',
  '--muted',
  '--muted-foreground',
  '--secondary',
  '--accent',
  '--popover',
  '--input',
  '--ring',
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--radius',
  '--font-sans',
  '--font-mono',
] as const;

export function readVisualThemePayload(): VisualThemePayload {
  if (typeof document === 'undefined') {
    return {
      theme: 'dark',
      tokens: {
        '--eclipse-bg': '#0c0c0e',
        '--eclipse-surface': '#0c0c0e',
        '--eclipse-fg': '#f5f5f5',
        '--eclipse-muted': '#a1a1aa',
        '--eclipse-border': 'rgba(255, 255, 255, 0.14)',
        '--eclipse-card': '#0c0c0e',
        '--eclipse-accent': '#b4ff42',
      },
    };
  }
  const root = document.documentElement;
  const theme: 'dark' | 'light' = root.classList.contains('dark') ? 'dark' : 'light';
  const tokens: Record<string, string> = {};
  try {
    const cs = getComputedStyle(root);
    for (const v of FORWARDED_VARS) {
      const val = cs.getPropertyValue(v).trim();
      if (val) tokens[v] = val;
    }
    const card = tokens['--card'] || (theme === 'dark' ? '#0c0c0e' : '#f2f2f4');
    const background = tokens['--background'] || card;
    const surface =
      tokens['--card'] && tokens['--background']
        ? `color-mix(in srgb, ${tokens['--card']} 55%, ${tokens['--background']})`
        : card;
    const fg = tokens['--foreground'] || (theme === 'dark' ? '#f5f5f5' : '#18181b');
    const accent = tokens['--primary'] || (theme === 'dark' ? '#b4ff42' : '#3f6212');
    tokens['--eclipse-bg'] = background;
    tokens['--eclipse-surface'] = surface;
    tokens['--eclipse-fg'] = fg;
    tokens['--eclipse-muted'] = tokens['--muted-foreground'] || (theme === 'dark' ? '#a1a1aa' : '#52525b');
    tokens['--eclipse-border'] = tokens['--border'] || (theme === 'dark' ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)');
    tokens['--eclipse-card'] = card;
    tokens['--eclipse-accent'] = accent;
    for (let i = 1; i <= 5; i += 1) {
      const chart = tokens[`--chart-${i}`];
      if (chart) tokens[`--eclipse-chart-${i}`] = chart;
    }
    if (tokens['--radius']) tokens['--eclipse-radius'] = tokens['--radius'];
    if (tokens['--font-sans']) tokens['--eclipse-font-sans'] = tokens['--font-sans'];
    if (tokens['--font-mono']) tokens['--eclipse-font-mono'] = tokens['--font-mono'];
  } catch {
    const dark = theme === 'dark';
    tokens['--eclipse-bg'] = dark ? '#0f0f0f' : '#ffffff';
    tokens['--eclipse-surface'] = dark ? '#0c0c0e' : '#f2f2f4';
    tokens['--eclipse-fg'] = dark ? '#f5f5f5' : '#18181b';
    tokens['--eclipse-muted'] = dark ? '#a1a1aa' : '#52525b';
    tokens['--eclipse-border'] = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)';
    tokens['--eclipse-card'] = dark ? '#0c0c0e' : '#f2f2f4';
    tokens['--eclipse-accent'] = dark ? '#b4ff42' : '#3f6212';
  }
  return {
    theme,
    tokens,
    reducedMotion:
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    locale: typeof navigator !== 'undefined' ? navigator.language : undefined,
  };
}

/** Append `#be-theme=...` so the iframe paints with the host theme before first frame. */
export function appendVisualThemeFragment(url: string, payload: VisualThemePayload): string {
  const base = url.split('#')[0];
  const encoded = encodeURIComponent(JSON.stringify(payload));
  return `${base}#be-theme=${encoded}`;
}

/** Best-effort viewer-theme feedback so `visual_preview` defaults to the active scheme. */
export async function syncViewerThemeToRuntime(
  threadId: string,
  appearance: 'dark' | 'light',
): Promise<void> {
  if (typeof fetch !== 'function') return;
  try {
    await fetch('/api/visuals/viewer-theme', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: threadId || 'default', appearance }),
    });
  } catch {
    /* non-fatal feedback signal */
  }
}
