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
    expect(context.primary).toBe('#b4ff42');
    expect(context.chart1).toBeUndefined();
  });

  it('forwards the extended host palette tokens and fonts when present', () => {
    const context = buildInteractiveContext({
      theme: 'light',
      background: '#f2f2f4',
      card: '#ffffff',
      cardForeground: '#18181b',
      popover: '#ffffff',
      popoverForeground: '#18181b',
      secondary: '#e4e4e7',
      secondaryForeground: '#18181b',
      mutedSurface: '#f4f4f5',
      primary: '#047857',
      primaryForeground: '#ffffff',
      accentSurface: '#f4f4f5',
      accentSurfaceForeground: '#047857',
      destructive: '#dc2626',
      destructiveForeground: '#ffffff',
      input: '#e4e4e7',
      ring: '#047857',
      chart1: '#047857',
      chart2: '#22c55e',
      chart3: '#ef4444',
      chart4: '#3b82f6',
      chart5: '#f59e0b',
      radius: '0.6rem',
      fontSans: 'system-ui, sans-serif',
      fontMono: 'monospace',
    });
    expect(context).toMatchObject({
      background: '#f2f2f4',
      card: '#ffffff',
      cardForeground: '#18181b',
      popover: '#ffffff',
      popoverForeground: '#18181b',
      secondary: '#e4e4e7',
      secondaryForeground: '#18181b',
      mutedSurface: '#f4f4f5',
      primary: '#047857',
      primaryForeground: '#ffffff',
      accentSurface: '#f4f4f5',
      accentSurfaceForeground: '#047857',
      destructive: '#dc2626',
      destructiveForeground: '#ffffff',
      input: '#e4e4e7',
      ring: '#047857',
      chart1: '#047857',
      chart2: '#22c55e',
      chart3: '#ef4444',
      chart4: '#3b82f6',
      chart5: '#f59e0b',
      radius: '0.6rem',
      fontSans: 'system-ui, sans-serif',
      fontMono: 'monospace',
    });
    expect(context.accent).toBe('#047857');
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
