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

export const CHARTS_LAYOUT_VERSION = 1;

export interface ChartsStudies {
  footprint: boolean;
  profile: boolean;
  tpo: boolean;
  bigTrades: boolean;
  dom: boolean;
  tape: boolean;
  heatmap: boolean;
}

export type ChartsPaneCount = 1 | 2 | 4;

export interface ChartsLayout {
  version: 1;
  symbol: string;
  market: string;
  timeframe: Timeframe;
  chartType: ChartType;
  /** Charts on screen: one, a stacked pair, or a 2×2 multi-timeframe grid. */
  panes: ChartsPaneCount;
  indicators: ChartIndicatorConfig[];
  studies: ChartsStudies;
  templateId: string | null;
}

export interface ChartsTemplate {
  id: string;
  label: string;
  description: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators: ChartIndicatorConfig[];
}

const CHART_TYPES: ChartType[] = [
  'candlestick', 'ohlc', 'line', 'area', 'baseline', 'heikin-ashi', 'histogram',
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
};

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
  return {
    version: CHARTS_LAYOUT_VERSION,
    symbol: sanitizeSymbol(raw.symbol),
    market: sanitizeMarket(raw.market),
    timeframe,
    chartType,
    panes: raw.panes === 4 ? 4 : raw.panes === 2 ? 2 : 1,
    indicators: sanitizeIndicators(raw.indicators),
    studies: sanitizeStudies(raw.studies),
    templateId: typeof raw.templateId === 'string' ? raw.templateId.slice(0, 40) : null,
  };
}

/** Apply a template while keeping the current instrument. `null` = unknown id. */
export function applyChartsTemplate(layout: ChartsLayout, templateId: string): ChartsLayout | null {
  const template = CHARTS_TEMPLATES.find((t) => t.id === templateId);
  if (!template) return null;
  return {
    ...layout,
    timeframe: template.timeframe,
    chartType: template.chartType,
    indicators: template.indicators.map((i) => ({ id: i.id, settings: { ...i.settings } })),
    templateId: template.id,
  };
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
      key(template.indicators) === key(layout.indicators)
    ) {
      return template.id;
    }
  }
  return null;
}
