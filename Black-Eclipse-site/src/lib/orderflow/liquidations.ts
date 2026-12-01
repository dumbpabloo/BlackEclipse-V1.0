// ── Liquidations (public Binance futures force-order stream) ─────────────────
// Binance publishes liquidations on `wss://fstream.binance.com/ws/!forceOrder@arr`
// with no key. The payload is normalized here so the panel only ever renders
// real force orders; a malformed or unrelated event returns null.

export interface Liquidation {
  id: string;
  ts: number;
  symbol: string;
  /** The side that was liquidated. */
  side: 'long' | 'short';
  price: number;
  qty: number;
  notional: number;
}

interface ForceOrder {
  e?: string;
  E?: number;
  o?: {
    s?: string;
    S?: string;
    q?: string | number;
    p?: string | number;
    T?: number;
    i?: number | string;
  };
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Binance `S` is the taker side of the liquidation order: SELL closes a long,
 * BUY closes a short. The ticker filter keeps the panel on the charted market.
 */
export function normalizeLiquidation(raw: unknown, ticker?: string): Liquidation | null {
  if (!raw || typeof raw !== 'object') return null;
  const event = raw as ForceOrder;
  const order = event.o;
  if (!order) return null;
  const symbol = String(order.s ?? '').toUpperCase();
  if (!symbol) return null;
  if (ticker && symbol !== ticker.toUpperCase()) return null;
  const price = num(order.p);
  const qty = num(order.q);
  if (price <= 0 || qty <= 0) return null;
  const ts = num(order.T) || num(event.E) || Date.now();
  return {
    id: `${symbol}-${ts}-${order.i ?? `${price}-${qty}`}`,
    ts,
    symbol,
    side: String(order.S ?? '').toUpperCase() === 'SELL' ? 'long' : 'short',
    price,
    qty,
    notional: price * qty,
  };
}

export interface LiquidationSummary {
  longNotional: number;
  shortNotional: number;
  total: number;
  count: number;
}

export function summarizeLiquidations(rows: Liquidation[]): LiquidationSummary {
  let longNotional = 0;
  let shortNotional = 0;
  for (const row of rows) {
    if (row.side === 'long') longNotional += row.notional;
    else shortNotional += row.notional;
  }
  return {
    longNotional,
    shortNotional,
    total: longNotional + shortNotional,
    count: rows.length,
  };
}
