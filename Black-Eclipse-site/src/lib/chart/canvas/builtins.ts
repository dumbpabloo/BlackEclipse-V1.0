// Registers the built-in layer/pane stack. Imported by the renderer once; the
// renderer then invokes registered layers instead of hard-coding each surface.

import { registerLayer, getLayer } from './registry';
import {
  renderBubblesSurface,
  renderDepthHeatmapSurface,
  renderFootprintSurface,
  renderLiquidationsSurface,
  renderMonitorSurface,
  renderOrderbook3DSurface,
  renderProfileSurface,
  renderToolPaneSurface,
  renderTpoSurface,
} from './surfaces';
import { drawToolOutput } from './tool-renderer';

function registerOnce(id: string, def: Parameters<typeof registerLayer>[0]): void {
  if (!getLayer(id)) registerLayer(def);
}

registerOnce('builtin.footprint', {
  id: 'builtin.footprint',
  title: 'Footprint',
  placement: 'main-over',
  order: 10,
  enabled: (input) => Boolean((input.showFootprint || input.chartType === 'orderflow') && input.footprint && input.footprint.columns?.length),
  render: renderFootprintSurface,
});

registerOnce('builtin.profile', {
  id: 'builtin.profile',
  title: 'Volume profile',
  placement: 'main-over',
  order: 20,
  enabled: (input) => input.showProfile !== false,
  render: renderProfileSurface,
});

registerOnce('builtin.bubbles', {
  id: 'builtin.bubbles',
  title: 'Volume bubbles',
  placement: 'main-over',
  order: 30,
  enabled: (input) => Boolean(input.surfaces?.bubbles?.length),
  render: renderBubblesSurface,
});

registerOnce('builtin.liquidations', {
  id: 'builtin.liquidations',
  title: 'Liquidations',
  placement: 'main-over',
  order: 32,
  enabled: (input) => Boolean(input.surfaces?.liquidations?.length),
  render: renderLiquidationsSurface,
});

registerOnce('builtin.tool-overlays', {
  id: 'builtin.tool-overlays',
  title: 'Chart Tool overlays',
  placement: 'main-over',
  order: 40,
  enabled: (input) => Array.isArray(input.toolOverlays) && input.toolOverlays.length > 0,
  render: (c) => {
    for (const tool of c.input.toolOverlays ?? []) {
      drawToolOutput(c.ctx, c.input, c.pane, tool, c.range.first, c.range.last, c.xFor, (value) => c.yFor(value));
    }
  },
});

registerOnce('builtin.tool-pane', {
  id: 'builtin.tool-pane',
  title: 'Chart Tool pane',
  placement: 'pane',
  order: 10,
  matchesPane: (pane) => pane.type === 'tool',
  domain: (input, pane) => {
    const output = pane.toolId ? input.toolPanes?.get(pane.toolId) : undefined;
    const d = output?.domain;
    if (d && Number.isFinite(d.min) && Number.isFinite(d.max) && d.max > d.min) return d;
    if (!output?.display?.length) return null;
    let min = Infinity;
    let max = -Infinity;
    const push = (v: unknown) => {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    };
    const first = Math.max(0, input.range?.first ?? 0);
    const last = input.range?.last ?? input.bars.length - 1;
    for (const cmd of output.display) {
      if (cmd.t === 'line' || cmd.t === 'histogram' || cmd.t === 'bars') {
        if (Array.isArray(cmd.values)) {
          const end = Math.min(cmd.values.length - 1, last);
          for (let i = first; i <= end; i += 1) {
            const v = cmd.values[i];
            if (cmd.t === 'bars' && cmd.negative && typeof v === 'number') push(-Math.abs(v));
            else push(v);
          }
          if (cmd.t === 'histogram' || cmd.t === 'bars') push(0);
        }
      } else if (cmd.t === 'band') {
        const end = Math.min(Math.max(cmd.upper.length, cmd.lower.length) - 1, last);
        for (let i = first; i <= end; i += 1) {
          push(cmd.upper[i]);
          push(cmd.lower[i]);
        }
      } else if (cmd.t === 'rule' && typeof cmd.price === 'number') {
        push(cmd.price);
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    if (max <= min) {
      const pad = Math.max(Math.abs(min) * 0.05, 1);
      return { min: min - pad, max: max + pad };
    }
    const pad = (max - min) * 0.1;
    return { min: min - pad, max: max + pad };
  },
  render: renderToolPaneSurface,
});

registerOnce('builtin.tpo', {
  id: 'builtin.tpo',
  title: 'TPO',
  placement: 'pane',
  order: 20,
  matchesPane: (pane) => pane.type === 'surface' && pane.surface === 'builtin.tpo',
  domain: (input) => {
    const levels = input.surfaces?.tpo?.levels as Array<{ price: number }> | undefined;
    if (!levels?.length) return null;
    const prices = levels.map((l) => l.price);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const pad = Math.max((max - min) * 0.08, 1e-6);
    return { min: min - pad, max: max + pad };
  },
  render: renderTpoSurface,
});

registerOnce('builtin.depth-heatmap', {
  id: 'builtin.depth-heatmap',
  title: 'Depth heatmap',
  placement: 'pane',
  order: 30,
  matchesPane: (pane) => pane.type === 'surface' && pane.surface === 'builtin.depth-heatmap',
  domain: (input) => {
    const grid = input.surfaces?.depthMap;
    if (!grid || !grid.rows) return null;
    const min = grid.lo;
    const max = grid.hi;
    return max > min ? { min, max } : null;
  },
  render: renderDepthHeatmapSurface,
});

registerOnce('builtin.orderbook-3d', {
  id: 'builtin.orderbook-3d',
  title: '3D order book',
  placement: 'pane',
  order: 32,
  matchesPane: (pane) => pane.type === 'surface' && pane.surface === 'builtin.orderbook-3d',
  domain: (input) => {
    const grid = input.surfaces?.depthMap;
    if (!grid || !grid.rows) return null;
    return grid.hi > grid.lo ? { min: grid.lo, max: grid.hi } : null;
  },
  render: renderOrderbook3DSurface,
});

registerOnce('builtin.monitor', {
  id: 'builtin.monitor',
  title: 'Monitor',
  placement: 'pane',
  order: 34,
  matchesPane: (pane) => pane.type === 'surface' && pane.surface === 'builtin.monitor',
  render: renderMonitorSurface,
});
