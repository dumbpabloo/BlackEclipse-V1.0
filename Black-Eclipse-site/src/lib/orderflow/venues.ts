// Public orderflow venue adapters (no API keys): Binance, Bybit, OKX, MEXC.
// One interface returns normalized trades + depth levels; the live route and
// SSE stream call these instead of hard-coding Binance. Unknown/unlisted
// symbols resolve to null so callers can emit an honest unavailable reason.

import { binanceSymbol } from '@/lib/chart/providers/binance-klines';

export type OrderflowVenue = 'binance' | 'bybit' | 'okx' | 'mexc' | 'hyperliquid';

export const ORDERFLOW_VENUES: OrderflowVenue[] = ['binance', 'bybit', 'okx', 'mexc', 'hyperliquid'];

export interface VenueTrade {
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
  tradeId: string;
  venue: OrderflowVenue;
}

export interface VenueDepth {
  available: true;
  ts: number;
  venue: OrderflowVenue;
  bids: Array<{ price: number; qty: number }>;
  asks: Array<{ price: number; qty: number }>;
}

export interface VenueTarget {
  venue: OrderflowVenue;
  ticker: string;
}

export function isOrderflowVenue(value: unknown): value is OrderflowVenue {
  return typeof value === 'string' && (ORDERFLOW_VENUES as string[]).includes(value);
}

function compactSymbol(symbol: string): string {
  return String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function splitBaseQuote(symbol: string, preferredQuote = 'USDT'): { base: string; quote: string } | null {
  const compact = compactSymbol(symbol);
  if (!compact) return null;
  for (const quote of ['USDT', 'USDC', 'USD', 'BTC', 'ETH']) {
    if (compact.endsWith(quote) && compact.length > quote.length) {
      return { base: compact.slice(0, -quote.length), quote: quote === 'USD' ? preferredQuote : quote };
    }
  }
  return { base: compact, quote: preferredQuote };
}

/**
 * Resolve a chart symbol to a venue's native ticker. With no explicit venue,
 * keep the historical default (Binance) so existing crypto charts behave the
 * same; an explicit venue opts into another adapter.
 */
export function resolveVenueTarget(symbol: string, requested?: string | null): VenueTarget | null {
  const venue = requested && requested.trim()
    ? requested.trim().toLowerCase() as OrderflowVenue
    : 'binance';
  if (!isOrderflowVenue(venue)) return null;
  if (venue === 'binance') {
    const ticker = binanceSymbol(symbol);
    if (ticker) return { venue, ticker };
    const parts = splitBaseQuote(symbol);
    return parts ? { venue, ticker: `${parts.base}${parts.quote}` } : null;
  }
  const parts = splitBaseQuote(symbol);
  if (!parts) return null;
  if (venue === 'hyperliquid') {
    return { venue, ticker: parts.base };
  }
  if (venue === 'bybit' || venue === 'mexc') {
    return { venue, ticker: `${parts.base}${parts.quote}` };
  }
  // OKX uses BASE-QUOTE instIds (e.g. BTC-USDT).
  return { venue, ticker: `${parts.base}-${parts.quote}` };
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJson(url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, {
    ...init,
    headers: { accept: 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(8_000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

function mapLevels(raw: unknown): Array<{ price: number; qty: number }> {
  return (Array.isArray(raw) ? raw : [])
    .map((level) => {
      if (Array.isArray(level)) return { price: num(level[0]), qty: num(level[1]) };
      if (level && typeof level === 'object') {
        const obj = level as Record<string, unknown>;
        return { price: num(obj.price), qty: num(obj.qty ?? obj.size) };
      }
      return null;
    })
    .filter((level): level is { price: number; qty: number } => Boolean(level) && level!.price > 0 && level!.qty > 0);
}

export async function fetchVenueTrades(
  venue: OrderflowVenue,
  ticker: string,
  limit = 200
): Promise<VenueTrade[]> {
  const cap = Math.max(1, Math.min(1000, Math.floor(limit)));
  if (venue === 'binance') {
    const rows = await fetchJson(`https://api.binance.com/api/v3/trades?symbol=${encodeURIComponent(ticker)}&limit=${cap}`);
    return (Array.isArray(rows) ? rows : []).map((row: Record<string, unknown>) => ({
      ts: num(row.time), price: num(row.price), qty: num(row.qty),
      side: row.isBuyerMaker === true ? 'sell' as const : 'buy' as const,
      tradeId: String(row.id ?? ''), venue,
    })).filter((t: VenueTrade) => t.price > 0 && t.qty > 0);
  }
  if (venue === 'bybit') {
    const body = await fetchJson(`https://api.bybit.com/v5/market/recent-trade?category=spot&symbol=${encodeURIComponent(ticker)}&limit=${Math.min(1000, cap)}`);
    const rows = body?.result?.list;
    if (!Array.isArray(rows)) throw new Error('bybit returned no trade list');
    return rows.map((row: Record<string, unknown>) => ({
      ts: num(row.time), price: num(row.price), qty: num(row.size),
      side: String(row.side).toLowerCase() === 'sell' ? 'sell' as const : 'buy' as const,
      tradeId: String(row.execId ?? ''), venue,
    })).filter((t: VenueTrade) => t.price > 0 && t.qty > 0);
  }
  if (venue === 'okx') {
    const body = await fetchJson(`https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(ticker)}&limit=${Math.min(500, cap)}`);
    if (String(body?.code) !== '0' || !Array.isArray(body?.data)) throw new Error(body?.msg || 'okx returned no trades');
    return body.data.map((row: Record<string, unknown>) => ({
      ts: num(row.ts), price: num(row.px), qty: num(row.sz),
      side: String(row.side).toLowerCase() === 'sell' ? 'sell' as const : 'buy' as const,
      tradeId: String(row.tradeId ?? ''), venue,
    })).filter((t: VenueTrade) => t.price > 0 && t.qty > 0);
  }
  if (venue === 'hyperliquid') {
    const body = await fetchJson('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'recentTrades', coin: ticker }),
    });
    if (!Array.isArray(body)) throw new Error('hyperliquid returned no trades');
    return body.slice(-cap).map((row: Record<string, unknown>) => ({
      ts: num(row.time), price: num(row.px), qty: num(row.sz),
      side: String(row.side).toUpperCase() === 'A' || String(row.side).toLowerCase() === 'sell' ? 'sell' as const : 'buy' as const,
      tradeId: String(row.tid ?? row.hash ?? ''), venue,
    })).filter((t: VenueTrade) => t.price > 0 && t.qty > 0);
  }
  // MEXC spot REST mirrors the Binance trade shape.
  const rows = await fetchJson(`https://api.mexc.com/api/v3/trades?symbol=${encodeURIComponent(ticker)}&limit=${cap}`);
  return (Array.isArray(rows) ? rows : []).map((row: Record<string, unknown>) => ({
    ts: num(row.time), price: num(row.price), qty: num(row.qty),
    side: row.isBuyerMaker === true ? 'sell' as const : 'buy' as const,
    tradeId: String(row.id ?? ''), venue,
  })).filter((t: VenueTrade) => t.price > 0 && t.qty > 0);
}

export async function fetchVenueDepth(
  venue: OrderflowVenue,
  ticker: string,
  limit = 100
): Promise<VenueDepth> {
  const size = Math.max(1, Math.min(500, Math.floor(limit)));
  if (venue === 'binance') {
    const body = await fetchJson(`https://api.binance.com/api/v3/depth?symbol=${encodeURIComponent(ticker)}&limit=${size}`);
    return { available: true, ts: Date.now(), venue, bids: mapLevels(body?.bids), asks: mapLevels(body?.asks) };
  }
  if (venue === 'bybit') {
    const body = await fetchJson(`https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${encodeURIComponent(ticker)}&limit=${size}`);
    const result = body?.result ?? {};
    return { available: true, ts: num(result.ts) || Date.now(), venue, bids: mapLevels(result.b), asks: mapLevels(result.a) };
  }
  if (venue === 'okx') {
    const body = await fetchJson(`https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(ticker)}&sz=${size}`);
    if (String(body?.code) !== '0' || !Array.isArray(body?.data) || !body.data[0]) throw new Error(body?.msg || 'okx returned no book');
    const book = body.data[0];
    return { available: true, ts: num(book.ts) || Date.now(), venue, bids: mapLevels(book.bids), asks: mapLevels(book.asks) };
  }
  if (venue === 'hyperliquid') {
    const body = await fetchJson('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin: ticker }),
    });
    const levels = Array.isArray(body?.levels) ? body.levels : [];
    const mapBook = (raw: unknown) => (Array.isArray(raw) ? raw : [])
      .map((level) => (level && typeof level === 'object'
        ? { price: num((level as Record<string, unknown>).px), qty: num((level as Record<string, unknown>).sz) }
        : null))
      .filter((level): level is { price: number; qty: number } => Boolean(level) && level!.price > 0 && level!.qty > 0);
    return {
      available: true, ts: num(body?.time) || Date.now(), venue,
      bids: mapBook(levels[0]).slice(0, size), asks: mapBook(levels[1]).slice(0, size),
    };
  }
  const body = await fetchJson(`https://api.mexc.com/api/v3/depth?symbol=${encodeURIComponent(ticker)}&limit=${size}`);
  return { available: true, ts: Date.now(), venue, bids: mapLevels(body?.bids), asks: mapLevels(body?.asks) };
}
