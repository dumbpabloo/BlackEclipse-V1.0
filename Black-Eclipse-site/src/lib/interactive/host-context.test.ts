import { describe, expect, it } from 'vitest';

import { buildInteractiveContext } from './host-context';

describe('buildInteractiveContext', () => {
  it('mixes the card tint over the page background into the surface', () => {
    const context = buildInteractiveContext({
      theme: 'dark',
      card: 'oklch(0.1448 0 0)',
      background: 'oklch(0 0 0)',
      foreground: 'oklch(0.9551 0 0)',
      muted: 'oklch(0.7 0 0)',
      border: 'oklch(1 0 0 / 12%)',
      accent: '#b4ff42',
    });
    expect(context.theme).toBe('dark');
    expect(context.surface).toBe('color-mix(in srgb, oklch(0.1448 0 0) 55%, oklch(0 0 0))');
    expect(context.foreground).toBe('oklch(0.9551 0 0)');
    expect(context.muted).toBe('oklch(0.7 0 0)');
    expect(context.border).toBe('oklch(1 0 0 / 12%)');
    expect(context.accent).toBe('#b4ff42');
  });

  it('falls back to a scheme-matched solid when a theme exposes no tokens', () => {
    const dark = buildInteractiveContext({ theme: 'dark' });
    const light = buildInteractiveContext({ theme: 'light' });
    expect(dark.surface).toMatch(/^#/);
    expect(light.surface).toMatch(/^#/);
    expect(dark.surface).not.toBe(light.surface);
    expect(dark.foreground).not.toBe(light.foreground);
  });
});
