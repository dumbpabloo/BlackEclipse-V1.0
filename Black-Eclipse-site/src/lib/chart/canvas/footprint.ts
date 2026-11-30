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
