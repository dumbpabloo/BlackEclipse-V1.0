// ── Crypto candles from Binance's public klines API ──────────────────────────
// No key, no SDK: GET /api/v3/klines returns OHLCV with real base-asset volume,
// which Yahoo's intraday crypto feed often reports as zero. Used by
// /api/price-history for CRYPTO symbols; failures fall through to the existing
// provider chain (never a fabricated bar).

import type { Bar } from '@/lib/scraper/yahoo-chart';

const BINANCE_BASES = new Set([
  'BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'MATIC',
  'POL', 'LTC', 'DOT', 'BCH', 'TRX', 'TON', 'SHIB', 'PEPE', 'SUI', 'NEAR',
  'APT', 'ARB', 'OP', 'ATOM', 'FIL', 'INJ', 'SEI', 'TIA', 'WIF', 'BONK',
  'RENDER', 'FET', 'TAO', 'STX', 'IMX', 'GRT', 'AAVE', 'UNI', 'ETC', 'XLM',
  'HBAR', 'VET', 'ALGO', 'SAND', 'MANA', 'AXS', 'CRV', 'MKR', 'SNX', 'COMP',
]);

const QUOTE_SUFFIXES = ['USDT', 'FDUSD', 'USDC', 'BUSD', 'TUSD', 'USD', 'BTC', 'ETH', 'BNB'];

/** `BTC` / `BTCUSD` / `BTCUSDT` → the Binance pair, or null for a non-crypto. */
export function binanceSymbol(symbol: string): string | null {
  const upper = symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!upper) return null;
  if (upper.endsWith('USDT')) return upper;
  for (const quote of QUOTE_SUFFIXES) {
    if (upper.endsWith(quote) && upper.length > quote.length) {
      const base = upper.slice(0, -quote.length);
      if (BINANCE_BASES.has(base) || base.length >= 2) return `${base}USDT`;
    }
  }
  return BINANCE_BASES.has(upper) ? `${upper}USDT` : null;
}

/** Chart timeframe → Binance interval, or null when unsupported. */
export function binanceInterval(interval: string): string | null {
  const key = interval.trim().toLowerCase();
  const map: Record<string, string> = {
    '1s': '1s',
    '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
    '60m': '1h',
    '1h': '1h', '2h': '2h', '4h': '4h', '6h': '6h', '8h': '8h', '12h': '12h',
    '1d': '1d', '1w': '1w', '1mo': '1M', '1month': '1M',
  };
  return map[key] ?? null;
}

const INTERVAL_MS: Record<string, number> = {
  '1s': 1_000,
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000,
  '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000, '6h': 21_600_000,
  '8h': 28_800_000, '12h': 43_200_000, '1d': 86_400_000, '1w': 604_800_000,
  '1M': 2_592_000_000,
};

/** Bars to request for a range, capped at Binance's 1000-per-call limit. */
export function binanceLimit(range: string, interval: string): number {
  const days: Record<string, number> = {
    '1d': 1, '5d': 5, '1mo': 30, '3mo': 90, '6mo': 180, '1y': 365,
    '2y': 730, '5y': 1825, 'max': 2000,
  };
  const span = (days[range.trim().toLowerCase()] ?? 90) * 86_400_000;
  const step = INTERVAL_MS[interval] ?? 86_400_000;
  return Math.max(60, Math.min(1000, Math.ceil(span / step) + 2));
}

/** Binance kline arrays → the app's Bar shape. Bad rows are dropped. */
export function barsFromKlines(rows: unknown): Bar[] {
  if (!Array.isArray(rows)) return [];
  const bars: Bar[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTime = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    if (![openTime, open, high, low, close].every(Number.isFinite)) continue;
    bars.push({
      date: new Date(openTime).toISOString(),
      time: openTime,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) ? volume : null,
    });
  }
  return bars.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
}

export interface BinanceSeries {
  ticker: string;
  bars: Bar[];
}

export async function fetchBinanceKlines(
  symbol: string,
  range: string,
  interval: string,
  fetcher: typeof fetch = fetch
): Promise<BinanceSeries | null> {
  const ticker = binanceSymbol(symbol);
  const binInterval = binanceInterval(interval);
  if (!ticker || !binInterval) return null;
  const url =
    `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(ticker)}` +
    `&interval=${encodeURIComponent(binInterval)}&limit=${binanceLimit(range, interval)}`;
  try {
    const res = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const bars = barsFromKlines(await res.json());
    return bars.length >= 2 ? { ticker, bars } : null;
  } catch {
    return null;
  }
}
