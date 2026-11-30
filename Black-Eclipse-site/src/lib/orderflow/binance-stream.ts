// ── Binance public stream framing (pure) ─────────────────────────────────────
// Kept separate from the collector so the framing rules can be tested without a
// socket or a database: URL construction and one combined-stream frame become
// normalized prints/books.

import {
  normalizeBinanceAggTrade,
  normalizeBinanceDepth,
  type DepthSnapshotInput,
  type TradeTickInput,
} from '@/lib/orderflow/normalize';

export const MAX_STREAM_BUFFER = 4000;
export const MAX_STREAM_DEPTH = 40;

export function binanceCombinedStreamUrl(symbols: string[]): string {
  const lower = symbols.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const streams = lower.flatMap((s) => [`${s}@aggTrade`, `${s}@depth20@100ms`]);
  return `wss://stream.binance.com:9443/stream?streams=${streams.join('/')}`;
}

/** Parse one combined-stream frame into the shared buffers. */
export function handleBinanceMessage(
  text: string,
  trades: TradeTickInput[],
  depth: DepthSnapshotInput[]
): void {
  let frame: unknown;
  try {
    frame = JSON.parse(text);
  } catch {
    return;
  }
  if (!frame || typeof frame !== 'object') return;
  const record = frame as { stream?: string; data?: Record<string, unknown> };
  const data = record.data ?? (record as Record<string, unknown>);
  const stream = record.stream ?? '';
  const symbol = String((data as { s?: unknown }).s ?? stream.split('@')[0] ?? '');
  if (!symbol) return;

  if (stream.includes('@aggTrade') || (data as { e?: unknown }).e === 'aggTrade') {
    const trade = normalizeBinanceAggTrade(data, symbol);
    if (trade) trades.push(trade);
    if (trades.length > MAX_STREAM_BUFFER) trades.splice(0, trades.length - MAX_STREAM_BUFFER);
    return;
  }
  if (stream.includes('@depth') || Array.isArray((data as { bids?: unknown }).bids)) {
    const book = normalizeBinanceDepth(data, symbol, 'binance', MAX_STREAM_DEPTH);
    if (book) depth.push(book);
    if (depth.length > MAX_STREAM_BUFFER) depth.splice(0, depth.length - MAX_STREAM_BUFFER);
  }
}
