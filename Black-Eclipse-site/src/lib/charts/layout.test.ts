import { describe, expect, it } from 'vitest';
import {
  applyChartsTemplate,
  CHARTS_TEMPLATES,
  derivePaneTree,
  EMPTY_STUDIES,
  defaultChartsLayout,
  flattenPaneTree,
  flattenPaneRows,
  groupPaneNodesHorizontal,
  matchingTemplate,
  movePaneNode,
  normalizeChartsLayout,
  removePaneNode,
  reorderPaneNodes,
  reorderPaneNodesById,
  surfacePaneLayout,
  stackPaneNodes,
  togglePaneCollapsed,
  normalizeChartsTemplates,
  templateFromLayout,
} from './layout';
import type { ChartPaneNode } from './layout';
import {
  readCachedLayout,
  writeCachedLayout,
  clearCachedLayout,
  CHARTS_LAYOUT_STORAGE_KEY,
  type ChartsLayoutStorage,
} from './layout-store';

function memoryStorage(seed: Record<string, string> = {}): ChartsLayoutStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

describe('charts layout document', () => {
  it('ships a sane default', () => {
    const layout = defaultChartsLayout();
    expect(layout).toMatchObject({
      version: 2,
      symbol: 'AAPL',
      market: 'US',
      timeframe: '1D',
      chartType: 'candlestick',
      indicators: [],
      tools: [],
      templateId: 'clean',
    });
    expect(layout.studies.footprint).toBe(false);
  });

  it('migrates a v1 layout to v2 and sanitizes attached tools', () => {
    const migrated = normalizeChartsLayout({
      version: 1,
      symbol: 'btcusdt',
      market: 'crypto',
      timeframe: '1m',
      studies: { footprint: true, profile: true },
      tools: [
        { instanceId: 'i1', slug: 'cvd', placement: 'pane', params: { signalPeriod: 8, bad: { nested: true } } },
        { instanceId: 'i1', slug: 'duplicate' },
        { instanceId: 'i2', slug: '', placement: 'pane' },
        { instanceId: 'i3', slug: 'volume-bubbles', placement: 'overlay' },
        'junk',
      ],
    });
    expect(migrated.version).toBe(2);
    expect(migrated.symbol).toBe('BTCUSDT');
    expect(migrated.studies).toMatchObject({ footprint: true, profile: true, liquidations: false });
    expect(migrated.paneTree).toEqual([]);
    expect(migrated.tools).toEqual([
      {
        instanceId: 'i1', slug: 'cvd', version: '1.0.0', placement: 'pane',
        params: { signalPeriod: 8 }, settings: {}, visible: true,
      },
      {
        instanceId: 'i3', slug: 'volume-bubbles', version: '1.0.0', placement: 'overlay',
        params: {}, settings: {}, visible: true,
      },
    ]);
  });

  it('applies built-in full orderflow templates with studies and pane tree', () => {
    const base = defaultChartsLayout({ symbol: 'BTCUSDT', market: 'CRYPTO' });
    const scalp = applyChartsTemplate(base, 'orderflow-scalp');
    expect(scalp).not.toBeNull();
    expect(scalp!.studies).toMatchObject({ footprint: true, profile: true, tpo: true, bigTrades: true, liquidations: true });
    expect(flattenPaneTree(scalp!.paneTree).map((leaf) => leaf.surface)).toEqual(['builtin.tpo']);
    expect(scalp!.symbol).toBe('BTCUSDT');
    const book = applyChartsTemplate(base, 'book-depth');
    expect(flattenPaneTree(book!.paneTree).map((leaf) => leaf.surface)).toEqual(['builtin.depth-heatmap']);
    expect(book!.studies).toMatchObject({ heatmap: true, dom: true, tape: true });
  });

  it('saves a full-layout template from the current chart and re-applies it', () => {
    const layout = defaultChartsLayout({
      symbol: 'NVDA', market: 'US', timeframe: '5m', chartType: 'area',
      indicators: [{ id: 'ema', settings: { period: 50 } }],
      studies: { footprint: true, profile: true, tpo: true, bigTrades: false, dom: false, tape: false, heatmap: false, liquidations: true },
      tools: [{ instanceId: 'i1', slug: 'cvd', version: '1.0.0', placement: 'pane', params: { signalPeriod: 8 }, settings: {}, visible: true }],
    });
    const template = templateFromLayout(layout, 'My Scalp');
    expect(template.custom).toBe(true);
    expect(template.label).toBe('My Scalp');
    expect(template.tools?.[0].slug).toBe('cvd');
    const applied = applyChartsTemplate(defaultChartsLayout(), template.id, [template]);
    expect(applied?.timeframe).toBe('5m');
    expect(applied?.chartType).toBe('area');
    expect(applied?.indicators).toEqual([{ id: 'ema', settings: { period: 50 } }]);
    expect(applied?.tools?.[0].instanceId).toBe('i1');
    expect(applied?.studies.liquidations).toBe(true);
    expect(applied?.templateId).toBe(template.id);
  });

  it('normalizes custom templates from storage without trusting bad fields', () => {
    const templates = normalizeChartsTemplates([
      { id: 'custom-a', label: 'A', timeframe: '5m', chartType: 'candlestick', indicators: [{ id: 'rsi', settings: { period: 7 } }], tools: [{ instanceId: 'x', slug: 'cvd' }], paneTree: [{ id: 'p1', kind: 'pane', surface: 'builtin.tpo' }] },
      { id: 'custom-a', label: 'duplicate' },
      { id: 'bad', label: 'Bad', timeframe: 'nope', chartType: 'sparkles' },
      'junk',
    ]);
    expect(templates.map((t) => t.id)).toEqual(['custom-a', 'bad']);
    expect(templates[0].tools?.[0].slug).toBe('cvd');
    expect(flattenPaneTree(templates[0].paneTree ?? []).map((l) => l.surface)).toEqual(['builtin.tpo']);
    expect(templates[1].timeframe).toBe('1D');
    expect(templates[1].chartType).toBe('candlestick');
  });

  it('reorders, collapses and removes panes in the layout pane tree', () => {
    const tree = normalizeChartsLayout({
      paneTree: [
        { id: 'pane-depth', kind: 'pane', surface: 'builtin.depth-heatmap', height: 0.3 },
        {
          id: 'split-1', kind: 'split', direction: 'vertical', children: [
            { id: 'pane-tpo', kind: 'pane', surface: 'builtin.tpo', height: 0.22 },
            { id: 'pane-x', kind: 'pane', surface: 'builtin.profile', height: 0.2 },
          ],
        },
      ],
    }).paneTree;
    const moved = movePaneNode(tree, 'pane-depth', 1);
    expect(flattenPaneTree(moved).map((leaf) => leaf.id)).toEqual(['pane-tpo', 'pane-x', 'pane-depth']);
    const innerMoved = movePaneNode(tree, 'pane-x', -1);
    expect(flattenPaneTree(innerMoved).map((leaf) => leaf.id)).toEqual(['pane-depth', 'pane-x', 'pane-tpo']);
    const collapsed = togglePaneCollapsed(moved, 'pane-tpo');
    expect(flattenPaneTree(collapsed)[0].collapsed).toBe(true);
    const removed = removePaneNode(collapsed, 'pane-x');
    expect(flattenPaneTree(removed).map((leaf) => leaf.id)).toEqual(['pane-tpo', 'pane-depth']);
    expect(movePaneNode(tree, 'pane-tpo', 1)).toBeTruthy();

    // Drag reorder keeps the split structure and validates permutations.
    const reordered = reorderPaneNodesById(tree, 'pane-depth', 'pane-x');
    expect(flattenPaneTree(reordered).map((leaf) => leaf.id)).toEqual(['pane-tpo', 'pane-depth', 'pane-x']);
    expect(reordered.some((node) => node.kind === 'split')).toBe(true);
    expect(reorderPaneNodes(reordered, ['pane-x', 'pane-tpo', 'pane-depth']).flatMap((node) =>
      node.kind === 'split' ? flattenPaneTree(node.children).map((leaf) => leaf.id) : [node.id]))
      .toEqual(['pane-x', 'pane-tpo', 'pane-depth']);
    // Bad permutations are refused without mutating the input.
    expect(reorderPaneNodes(tree, ['nope'])).toEqual(tree);
    expect(reorderPaneNodesById(tree, 'missing', 'pane-depth')).toEqual(tree);
  });

  it('normalizes a pane tree with vertical splits and flattens surface panes in order', () => {
    const layout = normalizeChartsLayout({
      symbol: 'BTCUSDT', market: 'CRYPTO',
      studies: { tpo: true, heatmap: true },
      paneTree: [
        { id: 'pane-depth', kind: 'pane', surface: 'builtin.depth-heatmap', height: 0.3 },
        {
          id: 'split-1', kind: 'split', direction: 'vertical', children: [
            { id: 'pane-tpo', kind: 'pane', surface: 'builtin.tpo', height: 0.99 },
            { id: 'junk', kind: 'pane', surface: '' },
          ],
        },
        { id: 'bad', kind: 'pane', surface: 42 },
      ],
    });
    expect(layout.paneTree).toHaveLength(2);
    const leaves = flattenPaneTree(layout.paneTree);
    expect(leaves.map((leaf) => leaf.surface)).toEqual(['builtin.depth-heatmap', 'builtin.tpo']);
    expect(leaves[0].height).toBe(0.3);
    expect(leaves[1].height).toBe(0.6);
    // A layout without paneTree derives the standard surface panes from studies.
    const derived = normalizeChartsLayout({ studies: { tpo: true } });
    expect(flattenPaneTree(derived.paneTree).map((leaf) => leaf.surface)).toEqual(['builtin.tpo']);
  });

  it('normalizes the pane count to one, two or four', () => {
    expect(normalizeChartsLayout({ panes: 4 }).panes).toBe(4);
    expect(normalizeChartsLayout({ panes: 2 }).panes).toBe(2);
    expect(normalizeChartsLayout({ panes: 9 }).panes).toBe(1);
    expect(normalizeChartsLayout({}).panes).toBe(1);
  });

  it('normalizes hostile input without throwing', () => {
    const layout = normalizeChartsLayout({
      symbol: '  btcusdt  ',
      market: 'crypto',
      timeframe: '17s',
      chartType: 'sparkles',
      indicators: [
        { id: 'ema', settings: { period: 21, label: 'fast', bad: { nested: true } } },
        { id: 'ema', settings: { period: 99 } },
        { id: 42 },
        { id: 'rsi', settings: null },
      ],
      studies: { footprint: true, profile: 'yes', dom: true },
      junk: true,
    });
    expect(layout.symbol).toBe('BTCUSDT');
    expect(layout.market).toBe('CRYPTO');
    expect(layout.timeframe).toBe('1D');
    expect(layout.chartType).toBe('candlestick');
    expect(layout.indicators).toEqual([
      { id: 'ema', settings: { period: 21, label: 'fast' } },
      { id: 'rsi', settings: {} },
    ]);
    expect(layout.studies).toMatchObject({ footprint: true, profile: false, dom: true });
  });

  it('caps symbols and indicator counts', () => {
    const layout = normalizeChartsLayout({
      symbol: 'A'.repeat(100),
      indicators: Array.from({ length: 20 }, (_, i) => ({ id: `i${i}` })),
    });
    expect(layout.symbol).toHaveLength(24);
    expect(layout.indicators).toHaveLength(8);
  });

  it('applies a template without changing the instrument', () => {
    const layout = defaultChartsLayout({ symbol: 'NVDA', market: 'US' });
    const next = applyChartsTemplate(layout, 'momentum');
    expect(next).not.toBeNull();
    expect(next?.symbol).toBe('NVDA');
    expect(next?.timeframe).toBe('4H');
    expect(next?.indicators.map((i) => i.id)).toEqual(['macd', 'rsi']);
    expect(next?.templateId).toBe('momentum');
    expect(applyChartsTemplate(layout, 'nope')).toBeNull();
  });

  it('round-trips every shipped template through the matcher', () => {
    for (const template of CHARTS_TEMPLATES) {
      const layout = applyChartsTemplate(defaultChartsLayout(), template.id)!;
      expect(matchingTemplate(layout)).toBe(template.id);
    }
    expect(matchingTemplate(defaultChartsLayout({ indicators: [{ id: 'sma', settings: {} }] }))).toBeNull();
  });
});

describe('charts layout cache', () => {
  it('writes and reads a normalized layout', () => {
    const storage = memoryStorage();
    const layout = defaultChartsLayout({ symbol: 'MSFT' });
    writeCachedLayout(layout, storage);
    expect(storage.data[CHARTS_LAYOUT_STORAGE_KEY]).toBeTruthy();
    expect(readCachedLayout(storage)).toEqual({ layout, corrupt: false });
  });

  it('falls back and preserves a corrupt payload', () => {
    const storage = memoryStorage({ [CHARTS_LAYOUT_STORAGE_KEY]: '{not json' });
    const result = readCachedLayout(storage);
    expect(result).toEqual({ layout: null, corrupt: true });
    expect(storage.data[CHARTS_LAYOUT_STORAGE_KEY]).toBe('{not json');
  });

  it('supports horizontal split rows in the pane tree and layout descriptors', () => {
    const tree: ChartPaneNode[] = [
      { id: 'split-h', kind: 'split', direction: 'horizontal', children: [
        { id: 'p1', kind: 'pane', surface: 'builtin.tpo', height: 0.2 },
        { id: 'p2', kind: 'pane', surface: 'builtin.monitor', height: 0.2 },
      ] },
      { id: 'p3', kind: 'pane', surface: 'builtin.depth-heatmap', height: 0.24 },
    ];
    const normalized = normalizeChartsLayout({ symbol: 'BTCUSDT', paneTree: tree });
    const split = normalized.paneTree[0];
    expect(split.kind).toBe('split');
    if (split.kind === 'split') expect(split.direction).toBe('horizontal');
    expect(flattenPaneRows(normalized.paneTree).map((row) => row.map((leaf) => leaf.id))).toEqual([['p1', 'p2'], ['p3']]);
    const descriptors = surfacePaneLayout(normalized.paneTree);
    expect(descriptors.map((d) => d.id)).toEqual(['p1', 'p2', 'p3']);
    expect(descriptors[0].row).toBe(descriptors[1].row);
    expect(descriptors[2].row).not.toBe(descriptors[0].row);
    expect(descriptors[0].width).toBeCloseTo(0.5, 5);
    expect(descriptors[1].width).toBeCloseTo(0.5, 5);
    expect(descriptors[2].width).toBe(1);
  });

  it('flattens horizontal splits back to a vertical stack via stackPaneNodes', () => {
    const tree: ChartPaneNode[] = [
      { id: 's', kind: 'split', direction: 'horizontal', children: [
        { id: 'a', kind: 'pane', surface: 'builtin.tpo' },
        { id: 'b', kind: 'pane', surface: 'builtin.monitor' },
      ] },
    ];
    expect(stackPaneNodes(tree).map((leaf) => leaf.id)).toEqual(['a', 'b']);
  });

  it('groups leaves horizontally with groupPaneNodesHorizontal', () => {
    const flat = [
      { id: 'tpo', kind: 'pane' as const, surface: 'builtin.tpo' },
      { id: 'mon', kind: 'pane' as const, surface: 'builtin.monitor' },
    ];
    const grouped = groupPaneNodesHorizontal(flat, ['tpo', 'mon']);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].kind).toBe('split');
    if (grouped[0].kind === 'split') {
      expect(grouped[0].direction).toBe('horizontal');
      expect(grouped[0].children).toHaveLength(2);
    }
    expect(flattenPaneTree(grouped).map((l) => l.id)).toEqual(['tpo', 'mon']);
  });

  it('derives Monitor and 3D order-book surface panes from studies', () => {
    const tree = derivePaneTree({ ...EMPTY_STUDIES, monitor: true, book3d: true });
    expect(flattenPaneTree(tree).map((leaf) => leaf.surface)).toEqual(['builtin.monitor', 'builtin.orderbook-3d']);
    expect(derivePaneTree(EMPTY_STUDIES)).toEqual([]);
  });

  it('clears only its own key', () => {
    const storage = memoryStorage({ other: 'x' });
    writeCachedLayout(defaultChartsLayout(), storage);
    clearCachedLayout(storage);
    expect(storage.data).toEqual({ other: 'x' });
  });
});
