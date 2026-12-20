'use client';

// ── Drawing Tools ──────────────────────────────────────────────────────────────
// Registry of drawing tools. Each tool defines how many anchor points it needs
// and how a completed drawing is built from those points.

import type { ChartDrawing, ChartPoint, DrawingDefinition, DrawingType } from '@/lib/chart/types';
import { makeDrawing } from './manager';

const registry = new Map<DrawingType, DrawingDefinition>();

function register(def: DrawingDefinition) {
  registry.set(def.type, def);
}

register({ type: 'trendline', name: 'Trendline', description: 'Line between two points.', icon: 'trending-up', points: 2 });
register({ type: 'ray', name: 'Ray', description: 'Line extending from a point.', icon: 'move-diagonal', points: 2 });
register({ type: 'horizontal', name: 'Horizontal Line', description: 'Price level line.', icon: 'minus', points: 1 });
register({ type: 'vertical', name: 'Vertical Line', description: 'Time level line.', icon: 'move-vertical', points: 1 });
register({ type: 'rectangle', name: 'Rectangle', description: 'Box between two points.', icon: 'square', points: 2 });
register({ type: 'fibonacci', name: 'Fibonacci', description: 'Retracement levels.', icon: 'git-branch', points: 2 });
register({ type: 'text', name: 'Text', description: 'Label on the chart.', icon: 'type', points: 1, needsText: true });
register({ type: 'arrow', name: 'Arrow', description: 'Directional arrow.', icon: 'arrow-up-right', points: 2 });
register({ type: 'measure', name: 'Measure', description: 'Distance between two points.', icon: 'ruler', points: 2 });
/** All two-anchor shapes handled identically by build/move/hit-test. */
const TWO_POINT_SHAPES: DrawingType[] = [
  'parallel-channel', 'fib-extension', 'square', 'circle', 'oval', 'triangle',
  'free-triangle', 'parallelogram', 'octagon', 'diamond', 'pentagon', 'hexagon',
  'star', 'cross', 'arrow-block', 'wedge', 'heart',
  'extended-line', 'info-line', 'price-range', 'date-range',
  'callout', 'price-label', 'anchored-vwap', 'pitchfork',
];

register({ type: 'long-position', name: 'Long Position', description: 'Entry / stop / take-profit.', icon: 'trending-up', points: 3 });
register({ type: 'short-position', name: 'Short Position', description: 'Entry / stop / take-profit.', icon: 'trending-down', points: 3 });
register({ type: 'parallel-channel', name: 'Parallel Channel', description: 'Trend channel with parallel offset.', icon: 'spline', points: 2 });
register({ type: 'horizontal-ray', name: 'Horizontal Ray', description: 'Price level extending right.', icon: 'arrow-left-right', points: 1 });
register({ type: 'fib-extension', name: 'Fib Extension', description: 'Fibonacci extension levels.', icon: 'git-branch', points: 2 });
register({ type: 'square', name: 'Square', description: 'Square box between two points.', icon: 'square', points: 2 });
register({ type: 'circle', name: 'Circle', description: 'Circle between two points.', icon: 'circle', points: 2 });
register({ type: 'oval', name: 'Oval', description: 'Ellipse between two points.', icon: 'circle', points: 2 });
register({ type: 'triangle', name: 'Triangle', description: 'Isosceles triangle.', icon: 'triangle', points: 2 });
register({ type: 'free-triangle', name: 'Free Triangle', description: 'Inverted free triangle.', icon: 'triangle', points: 2 });
register({ type: 'parallelogram', name: 'Parallelogram', description: 'Skewed parallelogram.', icon: 'square', points: 2 });
register({ type: 'octagon', name: 'Octagon', description: 'Eight-sided polygon.', icon: 'hexagon', points: 2 });
register({ type: 'diamond', name: 'Diamond', description: 'Rhombus between two points.', icon: 'diamond', points: 2 });
register({ type: 'pentagon', name: 'Pentagon', description: 'Five-sided polygon.', icon: 'pentagon', points: 2 });
register({ type: 'hexagon', name: 'Hexagon', description: 'Six-sided polygon.', icon: 'hexagon', points: 2 });
register({ type: 'star', name: 'Star', description: 'Five-point star.', icon: 'star', points: 2 });
register({ type: 'cross', name: 'Cross', description: 'Cross / plus mark.', icon: 'cross', points: 2 });
register({ type: 'arrow-block', name: 'Arrow Block', description: 'Filled directional block arrow.', icon: 'arrow-up-right', points: 2 });
register({ type: 'wedge', name: 'Wedge', description: 'Rising/falling wedge.', icon: 'triangle', points: 2 });
register({ type: 'heart', name: 'Heart', description: 'Heart outline.', icon: 'heart', points: 2 });
register({ type: 'brush', name: 'Brush', description: 'Freehand brush stroke.', icon: 'brush', points: 2 });
register({ type: 'highlighter', name: 'Highlighter', description: 'Translucent highlighter stroke.', icon: 'highlighter', points: 2 });
register({ type: 'extended-line', name: 'Extended Line', description: 'Line extending infinitely in both directions.', icon: 'trending-up', points: 2 });
register({ type: 'info-line', name: 'Info Line', description: 'Trend line with delta, % and bar count readout.', icon: 'ruler', points: 2 });
register({ type: 'price-range', name: 'Price Range', description: 'Vertical price delta and percentage box.', icon: 'ruler', points: 2 });
register({ type: 'date-range', name: 'Date Range', description: 'Horizontal bar count and elapsed time box.', icon: 'ruler', points: 2 });
register({ type: 'callout', name: 'Callout', description: 'Anchored callout note pointing to a bar.', icon: 'type', points: 2 });
register({ type: 'price-label', name: 'Price Label', description: 'Price tag anchored to a level.', icon: 'minus', points: 2 });
register({ type: 'anchored-vwap', name: 'Anchored VWAP', description: 'Volume-weighted average price from anchor bar.', icon: 'chart-line', points: 2 });
register({ type: 'pitchfork', name: 'Pitchfork', description: 'Andrew’s pitchfork channel.', icon: 'spline', points: 2 });

export function getDrawingDef(type: DrawingType): DrawingDefinition | undefined {
  return registry.get(type);
}

export function getAllDrawingDefs(): DrawingDefinition[] {
  return Array.from(registry.values());
}

/** Build a completed drawing from the collected anchor points. */
export function buildDrawing(type: DrawingType, points: ChartPoint[], text?: string): ChartDrawing {
  const d = makeDrawing(type);
  switch (type) {
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'rectangle':
    case 'fibonacci':
    case 'measure':
      return { ...d, start: points[0], end: points[1] } as ChartDrawing;
    case 'horizontal':
      return { ...d, price: points[0].price } as ChartDrawing;
    case 'horizontal-ray':
      return { ...d, start: points[0], end: { time: points[0].time, price: points[0].price } } as ChartDrawing;
    case 'vertical':
      return { ...d, time: points[0].time } as ChartDrawing;
    case 'text':
      return { ...d, point: points[0], text: text ?? '' } as ChartDrawing;
    case 'long-position':
    case 'short-position':
      return { ...d, entry: points[0], stop: points[1], takeProfit: points[2] } as ChartDrawing;
    case 'brush':
    case 'highlighter':
      return { ...d, type, start: points[0], end: points[1] ?? points[0], points: [points[0], points[1] ?? points[0]] } as ChartDrawing;
    default:
      if (TWO_POINT_SHAPES.includes(type)) {
        return { ...d, start: points[0], end: points[1] } as ChartDrawing;
      }
      return d as ChartDrawing;
  }
}
