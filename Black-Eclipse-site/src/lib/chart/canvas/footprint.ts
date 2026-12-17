// ── Orderflow: footprint feed shape for the canvas renderer ──────────────────
// This is the wire shape `/api/orderflow/footprints` returns, mirrored on the
// client. It is deliberately the same column/level vocabulary as the pure
// orderflow core, so a renderer never re-derives bins.

export interface FootprintCell {
  price: number;
  buy: number;
  sell: number;
  buyCount: number;
  sellCount: number;
}

export interface FootprintColumnData {
  start: number;
  end: number;
  buy: number;
  sell: number;
  delta: number;
  poc: number | null;
  high: number;
  low: number;
  levels: FootprintCell[];
}

export interface FootprintFeed {
  symbol: string;
  timeframe: string;
  bucketMs: number;
  step: number;
  trades: number;
  /** false = real prints; true would be a candle approximation. */
  derived: boolean;
  columns: FootprintColumnData[];
  truncated?: boolean;
  /** Optional render diagnostics (imbalance ratio, diagonal marks, scaling). */
  options?: Partial<FootprintRenderOptions>;
}

/** Footprint v3 render diagnostics. */
export interface FootprintRenderOptions {
  /** Buy/sell ratio that qualifies a level as imbalanced. */
  imbalanceRatio: number;
  /** Compare each level against its diagonal neighbour. */
  diagonalImbalance: boolean;
  /** Scale cell widths against the visible range or each column. */
  scale: 'visible' | 'column';
  showPoc: boolean;
  showDelta: boolean;
}

export const DEFAULT_FOOTPRINT_OPTIONS: FootprintRenderOptions = {
  imbalanceRatio: 3,
  diagonalImbalance: true,
  scale: 'visible',
  showPoc: true,
  showDelta: true,
};

export interface FootprintRowAnalysis {
  price: number;
  buy: number;
  sell: number;
  buyImbalance: boolean;
  sellImbalance: boolean;
  /** Buy dominated against the level below (diagonal imbalance). */
  diagonalBuy: boolean;
  /** Sell dominated against the level above (diagonal imbalance). */
  diagonalSell: boolean;
  isPoc: boolean;
}

/**
 * Analyse one column's price levels (ascending price) for footprint v3:
 * horizontal buy/sell imbalance (`1:ratio`), diagonal imbalance against the
 * neighbouring level, and POC. Pure so the renderer and tests agree.
 */
export function analyzeFootprintLevels(
  column: FootprintColumnData,
  options: Partial<FootprintRenderOptions> = {}
): FootprintRowAnalysis[] {
  const ratio = Math.max(1.5, options.imbalanceRatio ?? DEFAULT_FOOTPRINT_OPTIONS.imbalanceRatio);
  const levels = column.levels;
  const step = Math.abs(levels.length > 1 ? levels[1].price - levels[0].price : 1);
  const pocTolerance = (step || 1e-9) * 0.51;
  return levels.map((level, i) => {
    const below = levels[i - 1];
    const above = levels[i + 1];
    const buyImbalance = level.buy > 0 && level.buy >= Math.max(1e-9, level.sell) * ratio;
    const sellImbalance = level.sell > 0 && level.sell >= Math.max(1e-9, level.buy) * ratio;
    const diagonalBuy = level.buy > 0 && below != null && level.buy >= Math.max(1e-9, below.sell) * ratio;
    const diagonalSell = level.sell > 0 && above != null && level.sell >= Math.max(1e-9, above.buy) * ratio;
    return {
      price: level.price,
      buy: level.buy,
      sell: level.sell,
      buyImbalance,
      sellImbalance,
      diagonalBuy,
      diagonalSell,
      isPoc: column.poc != null && Math.abs(level.price - column.poc) <= pocTolerance,
    };
  });
}

/** The feed that covers a bar bucket start, or null. */
export function columnForBucket(feed: FootprintFeed | null | undefined, start: number): FootprintColumnData | null {
  if (!feed || feed.columns.length === 0) return null;
  // Buckets are short and sorted; a linear scan from the end is cheap and
  // tolerant of a bar whose timestamp is a few ms off the bucket boundary.
  for (let i = feed.columns.length - 1; i >= 0; i--) {
    const column = feed.columns[i];
    if (start >= column.start && start < column.end) return column;
    if (column.start < start && start - column.start > feed.bucketMs) break;
  }
  return null;
}
