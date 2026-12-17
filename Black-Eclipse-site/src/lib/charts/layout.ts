// ── Charts page layout document ──────────────────────────────────────────────
// The persisted shape of the Terminal › Charts page: symbol, timeframe, chart
// type, indicators and which orderflow studies are requested. Pure data with a
// strict normalizer so a corrupt or older payload can never crash the page; the
// store (layout-store.ts) decides where it is saved.

import {
  TIMEFRAMES,
  type ChartIndicatorConfig,
  type ChartType,
  type Timeframe,
} from '@/lib/chart/types';

export const CHARTS_LAYOUT_VERSION = 2;

export interface ChartToolLayoutItem {
  instanceId: string;
  slug: string;
  version: string;
  placement: 'overlay' | 'pane' | 'dock';
  params: Record<string, unknown>;
  settings: Record<string, unknown>;
  visible: boolean;
}

export interface ChartsStudies {
  footprint: boolean;
  profile: boolean;
  tpo: boolean;
  bigTrades: boolean;
  dom: boolean;
  tape: boolean;
  heatmap: boolean;
  liquidations: boolean;
  /** Orderflow Monitor pane (gauges + surface readouts). */
  monitor?: boolean;
  /** 3D order-book depth surface pane. */
  book3d?: boolean;
}

/** One leaf pane in the layout pane tree. */
export interface ChartPaneLeaf {
  id: string;
  kind: 'pane';
  /** Registered surface id (e.g. `builtin.tpo`, `builtin.depth-heatmap`). */
  surface?: string;
  title?: string;
  height?: number;
  collapsed?: boolean;
  /** Width fraction when this leaf sits in a horizontal split row. */
  width?: number;
}

/** A split groups panes vertically (stacked) or horizontally (side by side). */
export interface ChartPaneSplit {
  id: string;
  kind: 'split';
  direction: 'vertical' | 'horizontal';
  children: ChartPaneNode[];
}

export type ChartPaneNode = ChartPaneLeaf | ChartPaneSplit;

export type ChartsPaneCount = 1 | 2 | 4;

export interface ChartsLayout {
  version: 2;
  symbol: string;
  market: string;
  timeframe: Timeframe;
  chartType: ChartType;
  /** Charts on screen: one, a stacked pair, or a 2×2 multi-timeframe grid. */
  panes: ChartsPaneCount;
  indicators: ChartIndicatorConfig[];
  studies: ChartsStudies;
  /** Chart Tool instances attached to the chart (overlays, panes, dock). */
  tools: ChartToolLayoutItem[];
  /** Pane tree: ordered surface panes, optionally grouped in vertical splits. */
  paneTree: ChartPaneNode[];
  templateId: string | null;
}

export interface ChartsTemplate {
  id: string;
  label: string;
  description: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators: ChartIndicatorConfig[];
  /** Full-layout templates also carry studies, pane tree and tool instances. */
  studies?: ChartsStudies;
  paneTree?: ChartPaneNode[];
  tools?: ChartToolLayoutItem[];
  custom?: boolean;
}

const CHART_TYPES: ChartType[] = [
  'candlestick', 'ohlc', 'line', 'area', 'baseline', 'heikin-ashi', 'histogram', 'orderflow', 'renko',
];

const MAX_INDICATORS = 8;
const MAX_SYMBOL_LENGTH = 24;
const MAX_MARKET_LENGTH = 16;

export const EMPTY_STUDIES: ChartsStudies = {
  footprint: false,
  profile: false,
  tpo: false,
  bigTrades: false,
  dom: false,
  tape: false,
  heatmap: false,
  liquidations: false,
  monitor: false,
  book3d: false,
};

export function derivePaneTree(studies: ChartsStudies): ChartPaneNode[] {
  const leaves: ChartPaneLeaf[] = [];
  if (studies.monitor) leaves.push({ id: 'pane-monitor', kind: 'pane', surface: 'builtin.monitor', title: 'Monitor', height: 0.18 });
  if (studies.tpo) leaves.push({ id: 'pane-tpo', kind: 'pane', surface: 'builtin.tpo', title: 'TPO', height: 0.22 });
  if (studies.heatmap) leaves.push({ id: 'pane-depth', kind: 'pane', surface: 'builtin.depth-heatmap', title: 'Depth heatmap', height: 0.24 });
  if (studies.book3d) leaves.push({ id: 'pane-book3d', kind: 'pane', surface: 'builtin.orderbook-3d', title: '3D order book', height: 0.26 });
  return leaves;
}

function indicator(id: string, settings: Record<string, number | string | boolean> = {}): ChartIndicatorConfig {
  return { id, settings };
}

/** Data-only starting points. They never toggle a study the engine cannot draw. */
export const CHARTS_TEMPLATES: ChartsTemplate[] = [
  {
    id: 'clean',
    label: 'Clean',
    description: 'Price and volume only.',
    timeframe: '1D',
    chartType: 'candlestick',
    indicators: [],
  },
  {
    id: 'trend',
    label: 'Trend',
    description: 'EMA 50 + VWAP on a daily chart.',
    timeframe: '1D',
    chartType: 'candlestick',
    indicators: [indicator('ema', { period: 50 }), indicator('vwap')],
  },
  {
    id: 'momentum',
    label: 'Momentum',
    description: 'MACD + RSI on a 4-hour chart.',
    timeframe: '4H',
    chartType: 'candlestick',
    indicators: [indicator('macd'), indicator('rsi', { period: 14 })],
  },
  {
    id: 'volatility',
    label: 'Volatility',
    description: 'Bollinger Bands + ATR on a daily chart.',
    timeframe: '1D',
    chartType: 'candlestick',
    indicators: [indicator('bollinger'), indicator('atr', { period: 14 })],
  },
  {
    id: 'orderflow-scalp',
    label: 'Orderflow scalp',
    description: 'Footprint + exact profile + TPO + big prints + liquidations on 5m.',
    timeframe: '5m',
    chartType: 'candlestick',
    indicators: [],
    studies: { ...EMPTY_STUDIES, footprint: true, profile: true, tpo: true, bigTrades: true, liquidations: true },
    paneTree: [
      { id: 'pane-tpo', kind: 'pane', surface: 'builtin.tpo', title: 'TPO', height: 0.22 },
    ],
  },
  {
    id: 'book-depth',
    label: 'Book & depth',
    description: 'Depth heatmap + DOM ladder + tape on 1m.',
    timeframe: '1m',
    chartType: 'candlestick',
    indicators: [],
    studies: { ...EMPTY_STUDIES, profile: true, dom: true, tape: true, heatmap: true },
    paneTree: [
      { id: 'pane-depth', kind: 'pane', surface: 'builtin.depth-heatmap', title: 'Depth heatmap', height: 0.24 },
    ],
  },
];

export function defaultChartsLayout(overrides: Partial<ChartsLayout> = {}): ChartsLayout {
  return {
    version: CHARTS_LAYOUT_VERSION,
    symbol: 'AAPL',
    market: 'US',
    timeframe: '1D',
    chartType: 'candlestick',
    panes: 1,
    indicators: [],
    studies: { ...EMPTY_STUDIES, profile: true },
    tools: [],
    paneTree: [],
    templateId: 'clean',
    ...overrides,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeSettings(raw: unknown): Record<string, number | string | boolean> {
  if (!isRecord(raw)) return {};
  const out: Record<string, number | string | boolean> = {};
  for (const [key, value] of Object.entries(raw).slice(0, 24)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 64);
    else if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

function sanitizeIndicators(raw: unknown): ChartIndicatorConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ChartIndicatorConfig[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, settings: sanitizeSettings(entry.settings) });
    if (out.length >= MAX_INDICATORS) break;
  }
  return out;
}

function sanitizeStudies(raw: unknown): ChartsStudies {
  if (!isRecord(raw)) return { ...EMPTY_STUDIES };
  const out = { ...EMPTY_STUDIES };
  for (const key of Object.keys(out) as (keyof ChartsStudies)[]) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  return out;
}

// The pane tree is derived from studies for standard layouts; custom trees
// (including vertical splits) survive normalization.

function sanitizeTools(raw: unknown): ChartToolLayoutItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ChartToolLayoutItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const slug = typeof entry.slug === 'string' ? entry.slug.trim().slice(0, 48) : '';
    const instanceId = typeof entry.instanceId === 'string' ? entry.instanceId.trim().slice(0, 64) : '';
    if (!slug || !instanceId || seen.has(instanceId)) continue;
    seen.add(instanceId);
    const placement = entry.placement === 'overlay' || entry.placement === 'dock' ? entry.placement : 'pane';
    out.push({
      instanceId,
      slug,
      version: typeof entry.version === 'string' ? entry.version.slice(0, 24) : '1.0.0',
      placement,
      params: isRecord(entry.params)
        ? Object.fromEntries(Object.entries(entry.params).slice(0, 24).filter(([, v]) =>
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
        : {},
      settings: isRecord(entry.settings)
        ? Object.fromEntries(Object.entries(entry.settings).slice(0, 24).filter(([, v]) =>
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
        : {},
      visible: entry.visible !== false,
    });
    if (out.length >= 12) break;
  }
  return out;
}

function clonePaneNodes(nodes: ChartPaneNode[]): ChartPaneNode[] {
  return (nodes ?? []).map((node) => node.kind === 'split'
    ? { ...node, children: clonePaneNodes(node.children) }
    : { ...node });
}

/** Move a surface pane one position up/down among its siblings. */
export function movePaneNode(nodes: ChartPaneNode[], id: string, direction: -1 | 1): ChartPaneNode[] {
  const list = clonePaneNodes(nodes);
  const reorder = (items: ChartPaneNode[]): boolean => {
    const index = items.findIndex((node) => node.kind === 'pane' && node.id === id);
    if (index >= 0) {
      const target = index + direction;
      if (target < 0 || target >= items.length) return true;
      const [item] = items.splice(index, 1);
      items.splice(target, 0, item);
      return true;
    }
    for (const node of items) {
      if (node.kind === 'split' && reorder(node.children)) return true;
    }
    return false;
  };
  reorder(list);
  return list;
}

export function togglePaneCollapsed(nodes: ChartPaneNode[], id: string): ChartPaneNode[] {
  const list = clonePaneNodes(nodes);
  const walk = (items: ChartPaneNode[]) => {
    for (const node of items) {
      if (node.kind === 'split') walk(node.children);
      else if (node.id === id) node.collapsed = !node.collapsed;
    }
  };
  walk(list);
  return list;
}

export function removePaneNode(nodes: ChartPaneNode[], id: string): ChartPaneNode[] {
  const prune = (items: ChartPaneNode[]): ChartPaneNode[] => {
    const out: ChartPaneNode[] = [];
    for (const node of items) {
      if (node.kind === 'pane') {
        if (node.id !== id) out.push({ ...node });
      } else {
        const children = prune(node.children);
        if (children.length) out.push({ ...node, children });
      }
    }
    return out;
  };
  return prune(nodes ?? []);
}

/** Reorder surface leaves to match `orderedIds`, keeping split structure. */
export function reorderPaneNodes(nodes: ChartPaneNode[], orderedIds: string[]): ChartPaneNode[] {
  const current = flattenPaneTree(nodes);
  if (orderedIds.length !== current.length) return clonePaneNodes(nodes);
  const byId = new Map(current.map((leaf) => [leaf.id, leaf]));
  const ordered = orderedIds.map((id) => byId.get(id));
  if (ordered.some((leaf) => !leaf) || new Set(orderedIds).size !== orderedIds.length) return clonePaneNodes(nodes);
  const queue = ordered.map((leaf) => ({ ...(leaf as ChartPaneLeaf) }));
  const rebuild = (items: ChartPaneNode[]): ChartPaneNode[] => items.map((node) => (
    node.kind === 'split'
      ? { ...node, children: rebuild(node.children) }
      : { ...(queue.shift() ?? node) }
  ));
  return rebuild(clonePaneNodes(nodes));
}

/** Drag/drop helper: move `sourceId` to the slot occupied by `targetId`. */
export function reorderPaneNodesById(nodes: ChartPaneNode[], sourceId: string, targetId: string): ChartPaneNode[] {
  if (sourceId === targetId) return clonePaneNodes(nodes);
  const ids = flattenPaneTree(nodes).map((leaf) => leaf.id);
  if (!ids.includes(sourceId) || !ids.includes(targetId)) return clonePaneNodes(nodes);
  const next = ids.filter((id) => id !== sourceId);
  const targetIndex = next.indexOf(targetId);
  next.splice(targetIndex, 0, sourceId);
  return reorderPaneNodes(nodes, next);
}

export function flattenPaneTree(nodes: ChartPaneNode[]): ChartPaneLeaf[] {
  return flattenPaneRows(nodes).flat();
}

/**
 * Flatten the pane tree into horizontal rows, top to bottom. A `horizontal`
 * split becomes ONE row containing its leaves side by side; a `vertical` split
 * recurses into separate rows. Plain leaves are single-pane rows.
 */
export function flattenPaneRows(nodes: ChartPaneNode[]): ChartPaneLeaf[][] {
  const rows: ChartPaneLeaf[][] = [];
  const collectLeaves = (list: ChartPaneNode[], depth = 0): ChartPaneLeaf[] => {
    const out: ChartPaneLeaf[] = [];
    if (!Array.isArray(list) || depth > 4) return out;
    for (const node of list) {
      if (!node || typeof node !== 'object') continue;
      if (node.kind === 'split') out.push(...collectLeaves(node.children, depth + 1));
      else if (typeof node.surface === 'string' && node.surface.trim()) out.push(node);
    }
    return out;
  };
  const walk = (list: ChartPaneNode[], depth: number) => {
    if (!Array.isArray(list) || depth > 4) return;
    for (const node of list) {
      if (!node || typeof node !== 'object') continue;
      if (node.kind === 'split') {
        if (node.direction === 'horizontal') {
          const leaves = collectLeaves(node.children);
          if (leaves.length) rows.push(leaves);
        } else {
          walk(node.children, depth + 1);
        }
      } else if (typeof node.surface === 'string' && node.surface.trim()) {
        rows.push([node]);
      }
    }
  };
  walk(nodes, 0);
  return rows;
}

export interface SurfacePaneLayout {
  id: string;
  surface: string;
  height?: number;
  collapsed?: boolean;
  title?: string;
  /** Shared row id for horizontal split siblings. */
  row: string;
  /** Normalized width fraction within the row. */
  width: number;
}

/** Surface pane descriptors with grid placement for the canvas engine. */
export function surfacePaneLayout(nodes: ChartPaneNode[]): SurfacePaneLayout[] {
  const rows = flattenPaneRows(nodes);
  const out: SurfacePaneLayout[] = [];
  rows.forEach((leaves, rowIndex) => {
    const widths = leaves.map((leaf) => (typeof leaf.width === 'number' && Number.isFinite(leaf.width) && leaf.width > 0 ? leaf.width : 1));
    const total = widths.reduce((sum, w) => sum + w, 0) || 1;
    const row = `row-${rowIndex}`;
    leaves.forEach((leaf, i) => {
      out.push({
        id: leaf.id,
        surface: leaf.surface as string,
        ...(leaf.title ? { title: leaf.title } : {}),
        ...(leaf.height != null ? { height: leaf.height } : {}),
        ...(leaf.collapsed ? { collapsed: true } : {}),
        row,
        width: widths[i] / total,
      });
    });
  });
  return out;
}

/** Flatten horizontal splits back to a single vertical stack (keeps leaves). */
export function stackPaneNodes(nodes: ChartPaneNode[]): ChartPaneNode[] {
  const flatten = (list: ChartPaneNode[]): ChartPaneNode[] => {
    const out: ChartPaneNode[] = [];
    for (const node of list) {
      if (node.kind === 'split') out.push(...flatten(node.children));
      else out.push({ ...node });
    }
    return out;
  };
  return flatten(nodes ?? []);
}

/** Group the listed leaves into a horizontal split (side by side). */
export function groupPaneNodesHorizontal(nodes: ChartPaneNode[], ids: string[]): ChartPaneNode[] {
  const idSet = new Set(ids);
  if (idSet.size < 2) return clonePaneNodes(nodes);
  const grouped: ChartPaneLeaf[] = [];
  const rest: ChartPaneNode[] = [];
  for (const leaf of flattenPaneTree(nodes)) {
    if (idSet.has(leaf.id)) grouped.push({ ...leaf, width: 1 });
  }
  if (grouped.length < 2) return clonePaneNodes(nodes);
  let inserted = false;
  const prune = (items: ChartPaneNode[]): ChartPaneNode[] => {
    const out: ChartPaneNode[] = [];
    for (const node of items) {
      if (node.kind === 'pane') {
        if (idSet.has(node.id)) continue;
        out.push({ ...node });
      } else {
        const children = prune(node.children);
        if (children.length) out.push({ ...node, children });
      }
    }
    return out;
  };
  rest.push(...prune(nodes));
  if (!inserted) {
    inserted = true;
    rest.push({ id: 'split-horizontal-1', kind: 'split', direction: 'horizontal', children: grouped });
  }
  return rest;
}

function sanitizePaneTree(raw: unknown, depth = 0): ChartPaneNode[] {
  if (!Array.isArray(raw) || depth > 3) return [];
  const out: ChartPaneNode[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || out.length >= 16) continue;
    if (entry.kind === 'split') {
      const children = sanitizePaneTree(entry.children, depth + 1);
      if (children.length) {
        out.push({
          id: String(entry.id ?? `split-${depth}-${out.length}`).slice(0, 64),
          kind: 'split',
          direction: entry.direction === 'horizontal' ? 'horizontal' : 'vertical',
          children,
        });
      }
      continue;
    }
    const surface = typeof entry.surface === 'string' ? entry.surface.trim().slice(0, 64) : '';
    if (!surface) continue;
    out.push({
      id: String(entry.id ?? `pane-${out.length}`).slice(0, 64),
      kind: 'pane',
      surface,
      ...(typeof entry.title === 'string' ? { title: entry.title.slice(0, 80) } : {}),
      ...(typeof entry.height === 'number' && Number.isFinite(entry.height) ? { height: Math.min(0.6, Math.max(0.08, entry.height)) } : {}),
      ...(typeof entry.width === 'number' && Number.isFinite(entry.width) ? { width: Math.min(1, Math.max(0.05, entry.width)) } : {}),
      ...(entry.collapsed === true ? { collapsed: true } : {}),
    });
  }
  return out;
}

function sanitizeSymbol(raw: unknown): string {
  if (typeof raw !== 'string') return 'AAPL';
  const symbol = raw.trim().toUpperCase().slice(0, MAX_SYMBOL_LENGTH);
  return symbol || 'AAPL';
}

function sanitizeMarket(raw: unknown): string {
  if (typeof raw !== 'string') return 'US';
  return raw.trim().toUpperCase().slice(0, MAX_MARKET_LENGTH) || 'US';
}

/** Normalize an unknown payload. Never throws; unknown fields are dropped. */
export function normalizeChartsLayout(raw: unknown): ChartsLayout {
  const base = defaultChartsLayout();
  if (!isRecord(raw)) return base;
  const timeframe = TIMEFRAMES.includes(raw.timeframe as Timeframe)
    ? (raw.timeframe as Timeframe)
    : base.timeframe;
  const chartType = CHART_TYPES.includes(raw.chartType as ChartType)
    ? (raw.chartType as ChartType)
    : base.chartType;
  const studies = sanitizeStudies(raw.studies);
  const paneTree = raw.paneTree !== undefined ? sanitizePaneTree(raw.paneTree) : derivePaneTree(studies);
  return {
    version: CHARTS_LAYOUT_VERSION,
    symbol: sanitizeSymbol(raw.symbol),
    market: sanitizeMarket(raw.market),
    timeframe,
    chartType,
    panes: raw.panes === 4 ? 4 : raw.panes === 2 ? 2 : 1,
    indicators: sanitizeIndicators(raw.indicators),
    studies,
    // v1 layouts have no tools; migration is just an empty list. Legacy study
    // flags stay intact so the renderer keeps drawing them.
    tools: sanitizeTools(raw.tools),
    paneTree,
    templateId: typeof raw.templateId === 'string' ? raw.templateId.slice(0, 40) : null,
  };
}

/** Apply a template while keeping the current instrument. `null` = unknown id. */
export function applyChartsTemplate(
  layout: ChartsLayout,
  templateId: string,
  templates: ChartsTemplate[] = CHARTS_TEMPLATES,
): ChartsLayout | null {
  const template = templates.find((t) => t.id === templateId);
  if (!template) return null;
  const studies = template.studies ? sanitizeStudies(template.studies) : layout.studies;
  const paneTree = template.studies
    ? (template.paneTree ? sanitizePaneTree(template.paneTree) : derivePaneTree(studies))
    : (template.paneTree ? sanitizePaneTree(template.paneTree) : layout.paneTree);
  return {
    ...layout,
    timeframe: template.timeframe,
    chartType: template.chartType,
    indicators: template.indicators.map((i) => ({ id: i.id, settings: { ...i.settings } })),
    studies,
    paneTree,
    tools: template.tools ? sanitizeTools(template.tools) : layout.tools,
    templateId: template.id,
  };
}

/** Build a full-layout template document from the current chart layout. */
export function templateFromLayout(layout: ChartsLayout, label: string): ChartsTemplate {
  const clean = label.trim().slice(0, 60) || `${layout.symbol} ${layout.timeframe}`;
  return {
    id: `custom-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'template'}`,
    label: clean,
    description: `${layout.symbol} · ${layout.timeframe} · ${layout.indicators.length} indicators · ${layout.tools.length} tools`,
    timeframe: layout.timeframe,
    chartType: layout.chartType,
    indicators: layout.indicators.map((i) => ({ id: i.id, settings: { ...i.settings } })),
    studies: { ...layout.studies },
    paneTree: JSON.parse(JSON.stringify(layout.paneTree)) as ChartPaneNode[],
    tools: layout.tools.map((tool) => ({
      ...tool, params: { ...tool.params }, settings: { ...tool.settings },
    })),
    custom: true,
  };
}

/** Normalize custom templates loaded from storage/API. Never throws. */
export function normalizeChartsTemplates(raw: unknown): ChartsTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: ChartsTemplate[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry) || out.length >= 24) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim().slice(0, 64) : '';
    const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, 60) : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const timeframe = TIMEFRAMES.includes(entry.timeframe as Timeframe) ? (entry.timeframe as Timeframe) : '1D';
    const chartType = CHART_TYPES.includes(entry.chartType as ChartType) ? (entry.chartType as ChartType) : 'candlestick';
    out.push({
      id,
      label,
      description: typeof entry.description === 'string' ? entry.description.slice(0, 160) : '',
      timeframe,
      chartType,
      indicators: sanitizeIndicators(entry.indicators),
      ...(entry.studies !== undefined ? { studies: sanitizeStudies(entry.studies) } : {}),
      ...(entry.paneTree !== undefined ? { paneTree: sanitizePaneTree(entry.paneTree) } : {}),
      ...(entry.tools !== undefined ? { tools: sanitizeTools(entry.tools) } : {}),
      custom: true,
    });
  }
  return out;
}

/** The template a layout currently corresponds to, or null for a custom mix. */
export function matchingTemplate(layout: ChartsLayout): string | null {
  const key = (items: ChartIndicatorConfig[]) =>
    items
      .map((i) => `${i.id}:${JSON.stringify(i.settings)}`)
      .sort()
      .join('|');
  for (const template of CHARTS_TEMPLATES) {
    if (
      template.timeframe === layout.timeframe &&
      template.chartType === layout.chartType &&
      key(template.indicators) === key(layout.indicators) &&
      (!template.studies || (Object.keys(EMPTY_STUDIES) as (keyof ChartsStudies)[])
        .every((k) => template.studies![k] === layout.studies[k]))
    ) {
      return template.id;
    }
  }
  return null;
}
