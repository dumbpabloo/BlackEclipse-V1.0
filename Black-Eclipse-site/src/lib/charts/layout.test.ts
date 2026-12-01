import { describe, expect, it } from 'vitest';
import {
  applyChartsTemplate,
  CHARTS_TEMPLATES,
  defaultChartsLayout,
  matchingTemplate,
  normalizeChartsLayout,
} from './layout';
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
      version: 1,
      symbol: 'AAPL',
      market: 'US',
      timeframe: '1D',
      chartType: 'candlestick',
      indicators: [],
      templateId: 'clean',
    });
    expect(layout.studies.footprint).toBe(false);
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

  it('clears only its own key', () => {
    const storage = memoryStorage({ other: 'x' });
    writeCachedLayout(defaultChartsLayout(), storage);
    clearCachedLayout(storage);
    expect(storage.data).toEqual({ other: 'x' });
  });
});
