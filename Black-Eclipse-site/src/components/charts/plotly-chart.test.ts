import { describe, expect, it } from 'vitest';
import { layoutWithSceneOrbit, layoutWithTransparentModebar } from './plotly-chart';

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
