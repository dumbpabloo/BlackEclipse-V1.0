import { describe, expect, it } from 'vitest';
import {
  buildDrawing, getAllDrawingDefs, getDrawingDef,
} from './tools';
import { anchorPoints } from './renderer';
import { makeDrawing } from './manager';
import { shapePolygon } from './shape-geometry';
import type { DrawingType } from '@/lib/chart/types';

const LSE_TOOLS: DrawingType[] = [
  'trendline', 'ray', 'parallel-channel', 'horizontal', 'horizontal-ray', 'arrow',
  'vertical', 'text', 'fibonacci', 'fib-extension', 'rectangle', 'square', 'circle',
  'oval', 'triangle', 'free-triangle', 'parallelogram', 'octagon', 'diamond',
  'pentagon', 'hexagon', 'star', 'cross', 'arrow-block', 'wedge', 'heart', 'brush',
  'highlighter', 'long-position', 'short-position', 'measure',
];

describe('drawing tools registry', () => {
  it('covers all 31 LSE Terminal drawing tools', () => {
    const registered = getAllDrawingDefs().map((d) => d.type);
    for (const type of LSE_TOOLS) {
      expect(registered, type).toContain(type);
      expect(getDrawingDef(type)?.points, type).toBeGreaterThanOrEqual(1);
    }
  });

  it('builds every drawing type from its anchors', () => {
    const p1 = { time: 1000, price: 100 };
    const p2 = { time: 2000, price: 120 };
    const p3 = { time: 3000, price: 140 };
    for (const def of getAllDrawingDefs()) {
      const drawing = buildDrawing(def.type, def.points >= 3 ? [p1, p2, p3] : [p1, p2]);
      expect(drawing.type, def.type).toBe(def.type);
      expect(anchorPoints(drawing).length, def.type).toBeGreaterThan(0);
    }
  });

  it('creates two-anchor shapes and brush strokes with sane anchors', () => {
    const channel = makeDrawing('parallel-channel');
    expect('start' in channel && 'end' in channel).toBe(true);
    const brush = makeDrawing('brush');
    expect(brush.type).toBe('brush');
    if (brush.type === 'brush') expect(brush.points.length).toBe(1);
  });

  it('generates polygon outlines for every geometric shape', () => {
    const shapes = ['triangle', 'free-triangle', 'parallelogram', 'octagon', 'diamond', 'pentagon', 'hexagon', 'star', 'cross', 'arrow-block', 'wedge', 'heart'];
    for (const shape of shapes) {
      const pts = shapePolygon(shape, 50, 50, 20, 20);
      expect(pts.length, shape).toBeGreaterThanOrEqual(3);
      for (const [x, y] of pts) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
      }
    }
  });
});
