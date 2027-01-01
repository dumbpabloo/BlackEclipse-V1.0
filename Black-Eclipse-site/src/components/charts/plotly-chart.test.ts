import { describe, expect, it } from 'vitest';
import { layoutWithSafeAxes, layoutWithSceneOrbit, layoutWithThemeBackground, layoutWithTransparentModebar } from './plotly-chart';

describe('layoutWithSceneOrbit', () => {
  it('forces a 3-D scene to orbit even when the flat layout says pan', () => {
    const layout = layoutWithSceneOrbit(
      { dragmode: 'pan', scene: { camera: { eye: { x: 1, y: 2, z: 3 } } } },
      [{ type: 'scatter3d' }],
    );
    expect(layout.dragmode).toBe('pan');
    expect((layout.scene as Record<string, unknown>).dragmode).toBe('turntable');
  });

  it('keeps the camera and the rest of the scene intact', () => {
    const layout = layoutWithSceneOrbit(
      { scene: { aspectmode: 'cube', camera: { eye: { x: 1, y: 2, z: 3 } } } },
      [{ type: 'surface' }],
    );
    const scene = layout.scene as Record<string, unknown>;
    expect(scene.dragmode).toBe('turntable');
    expect(scene.aspectmode).toBe('cube');
    expect(scene.camera).toEqual({ eye: { x: 1, y: 2, z: 3 } });
  });

  it('leaves a 2-D layout alone', () => {
    const layout = { dragmode: 'pan', scene: { dragmode: 'turntable' } };
    expect(layoutWithSceneOrbit(layout, [{ type: 'scatter' }, { type: 'bar' }])).toBe(layout);
  });

  it('handles a missing data array', () => {
    const layout = { dragmode: 'pan' };
    expect(layoutWithSceneOrbit(layout, undefined)).toBe(layout);
  });
});

describe('PlotlyChart host class contract', () => {
  it('keeps a constant className so Plotly classes survive state updates', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('./plotly-chart.tsx', import.meta.url), 'utf8'),
    );
    expect(source).toContain('className="h-full w-full transition-opacity duration-300"');
    expect(source).toContain("style={{ opacity: state === 'ready' ? 1 : 0 }}");
    expect(source).not.toContain("state === 'ready' ? 'opacity-100' : 'opacity-0'");
  });
});

describe('layoutWithThemeBackground', () => {
  it('uses the theme background and text colours', () => {
    const base = { paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)' };
    const dark = { background: '#05060f', text: '#e6e8f2', mutedText: '#a1a1aa', border: '#26304a', dark: true };
    const light = { background: '#f6f6f7', text: '#18181b', mutedText: '#52525b', border: '#e4e4e7', dark: false };
    expect(layoutWithThemeBackground(base, dark)).toMatchObject({
      paper_bgcolor: '#05060f',
      plot_bgcolor: '#05060f',
      font: { color: '#e6e8f2' },
    });
    expect(layoutWithThemeBackground(base, light)).toMatchObject({
      paper_bgcolor: '#f6f6f7',
      plot_bgcolor: '#f6f6f7',
      font: { color: '#18181b' },
    });
  });
});

describe('layoutWithTransparentModebar', () => {
  it('forces the modebar background to transparent', () => {
    const layout = layoutWithTransparentModebar({ paper_bgcolor: 'rgba(0,0,0,0)' });
    const modebar = layout.modebar as Record<string, unknown>;
    expect(modebar.bgcolor).toBe('rgba(0,0,0,0)');
    expect(layout.paper_bgcolor).toBe('rgba(0,0,0,0)');
  });

  it('keeps author-set modebar overrides except bgcolor', () => {
    const layout = layoutWithTransparentModebar({
      modebar: { orientation: 'v', color: '#fff', bgcolor: 'rgba(0,0,0,0.5)' },
    });
    const modebar = layout.modebar as Record<string, unknown>;
    expect(modebar.orientation).toBe('v');
    expect(modebar.color).toBe('#fff');
    expect(modebar.bgcolor).toBe('rgba(0,0,0,0)');
  });
});

describe('layoutWithSafeAxes', () => {
  it('caps tick density on axes that have no explicit tick settings', () => {
    const layout = layoutWithSafeAxes({
      xaxis: { title: 'x', showgrid: true },
      yaxis: { title: 'y' },
      yaxis2: { overlaying: 'y' },
    });
    expect((layout.xaxis as Record<string, unknown>).nticks).toBe(6);
    expect((layout.yaxis as Record<string, unknown>).nticks).toBe(6);
    expect((layout.yaxis2 as Record<string, unknown>).nticks).toBe(6);
    expect((layout.xaxis as Record<string, unknown>).automargin).toBe(true);
  });

  it('preserves explicit tick settings', () => {
    const layout = layoutWithSafeAxes({
      xaxis: { nticks: 12 },
      yaxis: { tickmode: 'array', tickvals: [1, 2] },
      yaxis2: { dtick: 0.5 },
    });
    expect((layout.xaxis as Record<string, unknown>).nticks).toBe(12);
    expect((layout.yaxis as Record<string, unknown>).nticks).toBeUndefined();
    expect((layout.yaxis as Record<string, unknown>).tickmode).toBe('array');
    expect((layout.yaxis2 as Record<string, unknown>).dtick).toBe(0.5);
  });

  it('leaves non-axis keys alone', () => {
    const layout = { margin: { l: 10 }, legend: { x: 0 }, xaxis: {} };
    const out = layoutWithSafeAxes(layout);
    expect(out.margin).toBe(layout.margin);
    expect(out.legend).toBe(layout.legend);
  });
});
