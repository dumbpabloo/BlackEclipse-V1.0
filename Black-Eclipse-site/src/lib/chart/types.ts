// ── Eclipse Chart — core types ────────────────────────────────────────────────
// Framework-agnostic contracts shared by the native chart. The ChartWidget
// only talks to these types; it never depends on a specific renderer or data
// source.

/** One normalized OHLCV bar. Mirrors the shape served by /api/price-history. */
export interface PriceBar {
  date: string;
  /** Epoch ms of the bar's open — present for intraday bars (Yahoo timestamps). */
  time?: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

/** Supported timeframes. Architecture allows more to be added later. */
export type Timeframe =
  | '1s' | '5s' | '10s' | '15s' | '30s'
  | '1m' | '2m' | '3m' | '5m' | '10m' | '15m' | '30m'
  | '1H' | '2H' | '4H'
  | '1D' | '1W' | '1M';

/** Chart rendering styles. Phase 1 implements candlestick/ohlc/line/area. */
export type ChartType =
  | 'candlestick'
  | 'ohlc'
  | 'line'
  | 'area'
  | 'baseline'
  | 'heikin-ashi'
  | 'histogram'
  /** Delta-coloured candles + footprint clusters (needs trade prints). */
  | 'orderflow'
  /** Renko bricks derived from the price series (no extra feed). */
  | 'renko';

/** A chart provider - Eclipse (native). */
export type ChartProviderId = 'eclipse';

/**
 * The bar-unit viewport a provider exposes: pixels per bar, bars between the
 * newest bar and the right edge, and whether the view is pinned to live. This is
 * the renderer-neutral model in `src/lib/chart/viewport.ts`; a percent
 * `dataZoom` window is only a lossy view of it.
 */
export interface ChartViewport {
  spacing: number;
  offset: number;
  /** True when the newest bar sits at the right edge (offset ~ 0). */
  live: boolean;
  visibleBars: number;
}

/** A pane as the renderer lays it out (fractions of the plot area). */
export interface ChartPaneLayout {
  id: string;
  type: 'main' | 'volume' | 'indicator' | 'tool' | 'surface';
  indicatorId?: string;
  /** Tool render instance id for a `tool` pane. */
  toolId?: string;
  /** Registered surface id for a `surface` pane (e.g. builtin.depth-heatmap). */
  surface?: string;
  collapsed?: boolean;
  /** Panes sharing a `row` are laid out side by side horizontally. */
  row?: string;
  /** Width fraction within its horizontal row (defaults to equal shares). */
  width?: number;
  height: number;
}

/** Serializable chart state — the single source of truth for a chart instance. */
export interface ChartState {  symbol: string;
  market: string;
  timeframe: Timeframe;
  chartType: ChartType;
  provider: ChartProviderId;
  /** Indicator configs (Phase 2). */
  indicators: ChartIndicatorConfig[];
  /** Drawing objects (Phase 3). */
  drawings: ChartDrawing[];
  /** Pane layout (Phase 2). */
  panes: ChartPane[];
  /** Market-structure layers (Phase 5). */
  structure: Record<string, boolean>;
  /** Compare overlays — extra symbols drawn as % lines on the main pane. */
  compare: ChartCompareItem[];
  /** Optional per-bar colour overrides (e.g. highlight 3-candle swing pivots). */
  highlights?: ChartBarHighlight[];
  /** Free-form provider/engine settings. */
  settings: Record<string, unknown>;
}

/** One instrument overlaid on the chart for relative-performance comparison. */
/** Per-bar colour override for a live financial chart (response block highlights). */
export interface ChartBarHighlight {
  /** 0-based index of the bar in the fetched series. */
  index?: number;
  /** Bar date/category label (or epoch ms) to match instead of an index. */
  time?: string | number;
  /** Fill colour, hex (#rgb/#rrggbb/#rrggbbaa). */
  color: string;
  /** Optional outline colour (keeps a light-coloured candle visible on a light theme). */
  borderColor?: string;
  /** Optional short label (kept for producer intent; not drawn on the bar). */
  label?: string;
}

export interface ChartCompareItem {
  /** Stable id (symbol + market) so duplicates can be replaced. */
  id: string;
  symbol: string;
  market: string;
  /** Line color (hex). */
  color: string;
}

/** A compare series resolved to the primary chart's bars, rebased to % change. */
export interface ChartCompareSeries {
  id: string;
  symbol: string;
  color: string;
  /** Close price per primary bar index (null where the compare has no data). */
  values: (number | null)[];
  /** % change of the last value vs the first visible/first bar. */
  changePercent: number;
}

/** Indicator configuration — registry-driven (Phase 2). */
export interface ChartIndicatorConfig {
  id: string;
  settings: Record<string, number | string | boolean>;
}

/** A chart pane (main / volume / RSI / MACD …) — Phase 2. */
export interface ChartPane {
  id: string;
  type: 'main' | 'volume' | 'indicator';
  indicatorId?: string;
  height: number;
  collapsed: boolean;
}

// ── Indicator engine (Phase 2) ────────────────────────────────────────────────

/** Where an indicator's output is drawn. */
export type IndicatorPaneType = 'overlay' | 'separate';

/** A single computed indicator series (line, bar, or band). */
export interface IndicatorSeries {
  /** Stable id within the indicator (e.g. 'ema', 'macd', 'signal'). */
  id: string;
  label: string;
  /** Series kind — determines how it's rendered. */
  kind: 'line' | 'bar' | 'band';
  /** Values aligned to the candle index (null = no value). */
  data: (number | null)[];
  /** Optional band partner id (for Bollinger upper/lower). */
  bandId?: string;
  /** Optional color override. */
  color?: string;
}

/** The result of running an indicator over candles. */
export interface IndicatorResult {
  /** Series to render. */
  series: IndicatorSeries[];
  /** Which pane this indicator lives in. */
  pane: IndicatorPaneType;
  /** Suggested pane height (fraction of chart height) for separate panes. */
  paneHeight?: number;
  /** Y-axis min/max hints for separate panes (e.g. RSI 0–100). */
  yMin?: number;
  yMax?: number;
  /** Optional mark overlays (markLine/markArea/markPoint) for structure layers. */
  marks?: {
    markLine?: unknown[];
    markArea?: unknown[];
    markPoint?: unknown[];
  };
}

/** A configurable input for an indicator. */
export interface IndicatorInput {
  key: string;
  label: string;
  type: 'number' | 'select' | 'boolean';
  default: number | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
}

/** A registered indicator definition. */
export interface IndicatorDefinition {
  id: string;
  name: string;
  description: string;
  category: 'trend' | 'momentum' | 'volatility' | 'volume' | 'black-eclipse';
  inputs: IndicatorInput[];
  /**
   * Bars of history needed before the open bar for incremental preview
   * computations. A number or a function of settings; omitted uses the
   * registry's derived default (max numeric input × 5, clamped 16..512).
   */
  warmup?: number | ((settings: Record<string, number | string | boolean>) => number);
  /** Compute the indicator over candles. */
  calculate(candles: PriceBar[], settings: Record<string, number | string | boolean>): IndicatorResult;
}

// ── Drawing engine (Phase 3) ──────────────────────────────────────────────────

/** Supported drawing tool types. Covers the LSE Terminal 33-tool set. */
export type DrawingType =
  | 'trendline'
  | 'ray'
  | 'horizontal'
  | 'vertical'
  | 'rectangle'
  | 'fibonacci'
  | 'text'
  | 'arrow'
  | 'measure'
  | 'long-position'
  | 'short-position'
  | 'parallel-channel'
  | 'horizontal-ray'
  | 'fib-extension'
  | 'square'
  | 'circle'
  | 'oval'
  | 'triangle'
  | 'free-triangle'
  | 'parallelogram'
  | 'octagon'
  | 'diamond'
  | 'pentagon'
  | 'hexagon'
  | 'star'
  | 'cross'
  | 'arrow-block'
  | 'wedge'
  | 'heart'
  | 'brush'
  | 'highlighter'
  | 'extended-line'
  | 'info-line'
  | 'price-range'
  | 'date-range'
  | 'callout'
  | 'price-label'
  | 'anchored-vwap'
  | 'pitchfork';

/** Two-anchor geometric drawing (channels, extensions, shapes). */
export interface ShapeDrawing extends BaseDrawing {
  type:
    | 'parallel-channel' | 'horizontal-ray' | 'fib-extension'
    | 'square' | 'circle' | 'oval' | 'triangle' | 'free-triangle'
    | 'parallelogram' | 'octagon' | 'diamond' | 'pentagon' | 'hexagon'
    | 'star' | 'cross' | 'arrow-block' | 'wedge' | 'heart'
    | 'extended-line' | 'info-line' | 'price-range' | 'date-range'
    | 'callout' | 'price-label' | 'anchored-vwap' | 'pitchfork';
  start: ChartPoint;
  end: ChartPoint;
  fill?: string;
  fillOpacity?: number;
  /** Callout label (only used by `callout`; defaults to "Note"). */
  text?: string;
  /** Fibonacci extension levels (multiples of the start→end range). */
  levels?: number[];
}

/** Freehand brush/highlighter stroke. */
export interface BrushDrawing extends BaseDrawing {
  type: 'brush' | 'highlighter';
  start: ChartPoint;
  end: ChartPoint;
  points: ChartPoint[];
}

/** A market-coordinate point — the ONLY source of truth for drawing anchors. */
export interface ChartPoint {
  /** Unix timestamp (ms) of the anchor. Never a candle index. */
  time: number;
  /** Price of the anchor. */
  price: number;
}

/** Drawing style. */
export interface DrawingStyle {
  color: string;
  width: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  opacity?: number;
}

/** Base drawing — provider-independent, market-anchored. */
export interface BaseDrawing {
  id: string;
  type: DrawingType;
  visible: boolean;
  locked: boolean;
  selected?: boolean;
  style: DrawingStyle;
  createdAt: number;
  updatedAt: number;
}

/** Trendline / ray / arrow — two market anchors. */
export interface LineDrawing extends BaseDrawing {
  type: 'trendline' | 'ray' | 'arrow';
  start: ChartPoint;
  end: ChartPoint;
  extendLeft?: boolean;
  extendRight?: boolean;
}

/** Horizontal price line. */
export interface HorizontalDrawing extends BaseDrawing {
  type: 'horizontal';
  price: number;
}

/** Vertical time line. */
export interface VerticalDrawing extends BaseDrawing {
  type: 'vertical';
  time: number;
}

/** Rectangle — two market anchors. */
export interface RectangleDrawing extends BaseDrawing {
  type: 'rectangle';
  start: ChartPoint;
  end: ChartPoint;
  fill?: string;
  fillOpacity?: number;
}

/** Fibonacci retracement. */
export interface FibonacciDrawing extends BaseDrawing {
  type: 'fibonacci';
  start: ChartPoint;
  end: ChartPoint;
  levels: number[];
}

/** Text label. */
export interface TextDrawing extends BaseDrawing {
  type: 'text';
  point: ChartPoint;
  text: string;
}

/** Measure tool — distance between two points. */
export interface MeasureDrawing extends BaseDrawing {
  type: 'measure';
  start: ChartPoint;
  end: ChartPoint;
}

/** Long/short position — entry, stop, take-profit. */
export interface PositionDrawing extends BaseDrawing {
  type: 'long-position' | 'short-position';
  entry: ChartPoint;
  stop: ChartPoint;
  takeProfit: ChartPoint;
}

/** Union of all drawing types. */
export type ChartDrawing =
  | LineDrawing
  | HorizontalDrawing
  | VerticalDrawing
  | RectangleDrawing
  | FibonacciDrawing
  | TextDrawing
  | MeasureDrawing
  | PositionDrawing
  | ShapeDrawing
  | BrushDrawing;

/** A registered drawing tool definition. */
export interface DrawingDefinition {
  type: DrawingType;
  name: string;
  description: string;
  icon: string;
  /** Number of anchor points required to complete the drawing. */
  points: number;
  /** Whether the drawing needs a text label. */
  needsText?: boolean;
}

/** Drawing tool mode — cursor (select/move) vs a specific drawing tool. */
export type DrawingToolMode = 'cursor' | DrawingType;

// ── Market structure (Phase 5) ───────────────────────────────────────────────
// BlackEclipse-native analysis objects — NOT generic indicators. Each is a
// first-class, queryable object (type/start/end/high/low/strength/status) that
// the AI context (Phase 6) can read and agents can manipulate.

/** A swing high/low point. */
export interface SwingPoint {
  index: number;
  price: number;
  type: 'high' | 'low';
  strength: number;
}

/** Break of Structure — price breaks a prior swing. */
export interface BOS {
  index: number;
  price: number;
  direction: 'bullish' | 'bearish';
  /** Index of the swing that was broken. */
  brokenSwingIndex: number;
}

/** Change of Character — trend reversal signal. */
export interface CHOCH {
  index: number;
  price: number;
  direction: 'bullish' | 'bearish';
  /** Index of the swing that was broken. */
  brokenSwingIndex: number;
}

/** An order block — the last opposing candle before a strong move. */
export interface OrderBlock {
  index: number;
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
  direction: 'bullish' | 'bearish';
  strength: number;
  /** 'fresh' | 'mitigated' | 'invalid' */
  status: 'fresh' | 'mitigated' | 'invalid';
}

/** A Fair Value Gap — price imbalance between two candles. */
export interface FVG {
  index: number;
  startIndex: number;
  endIndex: number;
  top: number;
  bottom: number;
  direction: 'bullish' | 'bearish';
  /** 'open' | 'filled' */
  status: 'open' | 'filled';
}

/** A liquidity level — equal highs/lows or sweep. */
export interface LiquidityLevel {
  index: number;
  price: number;
  type: 'equal-high' | 'equal-low' | 'sweep-high' | 'sweep-low';
  strength: number;
}

/** Session high/low levels. */
export interface SessionLevel {
  index: number;
  high: number;
  low: number;
  open: number;
  close: number;
  /** 'asia' | 'london' | 'newyork' | 'day' */
  session: string;
}

/** Opening range (first N candles of a session). */
export interface OpeningRange {
  index: number;
  high: number;
  low: number;
  /** Candle index where the range was established. */
  rangeIndex: number;
}

/** The full market-structure analysis result for a symbol. */
export interface MarketStructureResult {
  symbol: string;
  timeframe: Timeframe;
  swings: SwingPoint[];
  bos: BOS[];
  choch: CHOCH[];
  orderBlocks: OrderBlock[];
  fvgs: FVG[];
  liquidity: LiquidityLevel[];
  sessions: SessionLevel[];
  openingRanges: OpeningRange[];
  /** Overall trend from the latest structure. */
  trend: 'bullish' | 'bearish' | 'ranging';
}

/** Data payload handed to a provider. */
export interface ChartData {
  symbol: string;
  market: string;
  currency: string;
  bars: PriceBar[];
  source: string;
}

/**
 * The provider contract. The ChartWidget drives a provider through these
 * methods and never touches the underlying renderer directly. Methods that
 * belong to later phases (indicators/drawings) are part of the contract now so
 * the abstraction is stable, but may be no-ops until implemented.
 */
export interface ChartProvider {
  readonly id: ChartProviderId;
  readonly label: string;

  /** Mount into a container element. */
  initialize(container: HTMLElement): void;
  /** Tear down and release resources. */
  destroy(): void;

  /** Change the symbol (keeps timeframe/chartType/state). */
  setSymbol(symbol: string, market: string): void;
  /** Change the timeframe without destroying chart state. */
  setTimeframe(timeframe: Timeframe): void;
  /** Feed normalized bars into the chart. */
  setData(data: ChartData): void;

  /** Add/remove an indicator (Phase 2). */
  addIndicator(config: ChartIndicatorConfig): void;
  removeIndicator(id: string): void;

  /** Add/remove a drawing (Phase 3). */
  addDrawing(drawing: ChartDrawing): void;
  removeDrawing(id: string): void;

  /** Switch the chart rendering style. */
  setChartType(type: ChartType): void;

  /** Update the live last price (Phase 4 — realtime). Optional. */
  setLivePrice?(price: number | null): void;

  /** Update per-bar colour highlights on the main price pane. Optional. */
  setHighlights?(highlights: ChartBarHighlight[]): void;

  /**
   * Update the compare overlays (extra symbols rebased to % on the main pane).
   * Optional — only providers that support comparison implement it.
   */
  setCompare?(series: ChartCompareSeries[]): void;

  /** Reflow to the container's current size. */
  resize(): void;

  /** Serialize the current view/state. */
  getState(): ChartState;
  /** Restore a previously serialized state. */
  restoreState(state: ChartState): void;

  // ── Optional capabilities (providers may no-op) ──────────────────────────

  /** Dense mode: tighter chrome + fewer labels for small multi-chart panels. */
  setCompact?(compact: boolean): void;
  /** Bar-unit viewport (px/bar model). Providers that cannot expose it no-op. */
  getViewport?(): ChartViewport | null;
  setViewport?(viewport: { spacing: number; offset: number }): void;
  /** Zoom by an exponential delta (positive = in) around the plot centre. */
  zoomViewport?(delta: number): void;
  /** Pin the view to the newest bar. */
  goToLive?(): void;
  /** Fit the full series in view. */
  resetZoom?(): void;
  /** Multiplicative zoom around the centre (0.7 = in, 1.4 = out). */
  zoomBy?(factor: number): void;
  /** Pan by a fraction of the visible span (negative = back in time). */
  panBy?(fraction: number): void;
  /** Subscribe to viewport changes (bar-unit zoom/pan). */
  onViewport?(cb: (viewport: ChartViewport) => void): void;
  /** Pane layout + resizing (price/volume/indicator panes). */
  getPaneLayout?(): ChartPaneLayout[];
  setPaneHeight?(id: string, height: number): void;
  onPanesChanged?(cb: (panes: ChartPaneLayout[]) => void): void;
  /** Subscribe to crosshair moves. `time` is a bar timestamp (ms) or null. */
  onCrosshair?(cb: (time: number | null) => void): void;
  /** Programmatically move the crosshair to a bar timestamp (linked charts). */
  setCrosshair?(time: number | null): void;
  /** Subscribe to visible-range (zoom) changes, expressed as 0–100 percent. */
  onRange?(cb: (range: { start: number; end: number }) => void): void;
  /** Programmatically set the visible range (linked charts). */
  setRange?(range: { start: number; end: number }): void;
}

/** Default chart state factory. */
export function defaultChartState(overrides: Partial<ChartState> = {}): ChartState {
  return {
    symbol: 'AAPL',
    market: 'US',
    timeframe: '1D',
    chartType: 'candlestick',
    provider: 'eclipse',
    indicators: [],
    drawings: [],
    panes: [],
    structure: {},
    compare: [],
    settings: {},
    ...overrides,
  };
}

/** Map a timeframe to the Yahoo chart interval + a sensible default range. */
export function timeframeToYahoo(timeframe: Timeframe): { interval: string; range: string } {
  switch (timeframe) {
    case '1s':
    case '5s':
    case '10s':
    case '15s':
    case '30s': return { interval: '1s', range: '1d' };
    case '1m': return { interval: '1m', range: '1d' };
    case '2m':
    case '10m': return { interval: '1m', range: '5d' };
    case '3m': return { interval: '3m', range: '1d' };
    case '5m': return { interval: '5m', range: '5d' };
    case '15m': return { interval: '15m', range: '1mo' };
    case '30m': return { interval: '30m', range: '1mo' };
    case '1H': return { interval: '60m', range: '3mo' };
    case '2H': return { interval: '60m', range: '6mo' };
    case '4H': return { interval: '60m', range: '6mo' };
    case '1D': return { interval: '1d', range: '6mo' };
    case '1W': return { interval: '1wk', range: '1y' };
    case '1M': return { interval: '1mo', range: '5y' };
  }
}

/** All supported timeframes, in display order. */
export const TIMEFRAMES: Timeframe[] = [
  '1s', '5s', '10s', '15s', '30s', '1m', '2m', '3m', '5m', '10m', '15m', '30m',
  '1H', '2H', '4H', '1D', '1W', '1M',
];

/** Chart types implemented in Phase 1. */
export const CHART_TYPES: ChartType[] = [
  'candlestick', 'ohlc', 'line', 'area',
];
