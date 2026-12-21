// Registered layer / pane surface stack for the canvas engine.
// Built-ins and extensible surfaces register once; the renderer invokes them in
// order through the same LayerContext. No renderer edits are needed to add a
// surface: declare its placement, optional matcher/domain and render function.

import type { PriceBar } from '@/lib/chart/types';
import type { PaneRect } from './geometry';
import type { PriceDomain } from './scales';
import type { CanvasTheme } from './theme';
import type { RenderInput } from './renderer';

export type LayerPlacement = 'main-under' | 'main-over' | 'pane';

export interface SurfaceHelpers {
  drawText: (
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    color: string,
    align?: CanvasTextAlign,
    baseline?: CanvasTextBaseline
  ) => void;
  setFont: (ctx: CanvasRenderingContext2D, theme: CanvasTheme, size?: number, weight?: number) => void;
  crisp: (value: number) => number;
  formatCompact: (value: number) => string;
  formatPriceSmart: (value: number) => string;
  roundRect: (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => void;
  barTime: (bar: PriceBar, index: number) => number;
}

export interface LayerContext {
  ctx: CanvasRenderingContext2D;
  /** The full RenderInput object (owned by the renderer). */
  input: RenderInput;
  /** The pane geometry + price domain the layer/pane draws into. */
  pane: { rect: PaneRect; domain: PriceDomain };
  range: { first: number; last: number };
  xFor: (index: number) => number;
  yFor: (value: number) => number;
  helpers: SurfaceHelpers;
}

export interface LayerDefinition {
  id: string;
  title: string;
  placement: LayerPlacement;
  /** Lower draws first among layers of the same placement. */
  order?: number;
  /** Optional gate on whether the layer draws for this render input. */
  enabled?: (input: RenderInput) => boolean;
  /** For pane layers: whether this layer renders that pane. */
  matchesPane?: (pane: PaneRect, input: RenderInput) => boolean;
  /** For pane layers: price domain of the pane, if this surface owns it. */
  domain?: (input: RenderInput, pane: PaneRect) => { min: number; max: number } | null;
  render: (context: LayerContext) => void;
}

const layers = new Map<string, LayerDefinition>();

export function registerLayer(def: LayerDefinition): void {
  if (!def || !def.id) throw new Error('layer id is required');
  layers.set(def.id, def);
}

export function unregisterLayer(id: string): boolean {
  return layers.delete(id);
}

export function getLayer(id: string): LayerDefinition | undefined {
  return layers.get(id);
}

export function listLayers(placement?: LayerPlacement): LayerDefinition[] {
  const all = [...layers.values()];
  return (placement ? all.filter((layer) => layer.placement === placement) : all)
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

export function listPaneLayers(): LayerDefinition[] {
  return listLayers('pane');
}

/** Test helper: remove registered layers (built-ins re-register on import). */
export function clearLayers(): void {
  layers.clear();
}
