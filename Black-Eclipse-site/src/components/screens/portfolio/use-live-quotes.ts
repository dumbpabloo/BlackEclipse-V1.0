'use client';

// Live quotes hook. Pulls live prices for a fund's symbols from JDDS
// /api/quote (same source as the rest of the app). The API returns each
// instrument's REAL market id and currency, and this hook keeps them: it used
// to re-derive a USD/PKR binary from a hardcoded symbol allowlist, which
// silently mislabelled an Indian or UK holding as USD (and mis-valued it 1:1
// against the dollar). A quote whose `found` is false (or whose price is not a
// positive finite number) carries `price: null` — never a fabricated $0 mark.

import { useEffect, useRef, useState } from 'react';
import { MARKET_CURRENCY } from '@/lib/markets';

export interface LiveQuote {
  symbol: string;
  name: string;
  /** Positive finite live price, or null when the symbol is unpriced/missing. */
  price: number | null;
  changePercent: number;
  /** ISO display/quote currency code for the instrument (USD, PKR, INR, ...). */
  currency: string;
  /** JDDS market id the quote resolved to (US, PK, IN, ...). */
  marketId: string;
  found: boolean;
}

/**
 * Best-effort market hint for a symbol, used only to disambiguate the HISTORY
 * request. The authoritative market comes back on the quote itself; this list
 * just avoids a wasted first lookup for the well-known names.
 */
export const MARKET_HINT: Record<string, string> = {
  BTC: 'CRYPTO', ETH: 'CRYPTO', SOL: 'CRYPTO', BNB: 'CRYPTO', XRP: 'CRYPTO',
  DOGE: 'CRYPTO', ADA: 'CRYPTO',
  UBL: 'PK', MEBL: 'PK', SAZEW: 'PK', OGDC: 'PK', LUCK: 'PK', HBL: 'PK',
  PSO: 'PK', ENGRO: 'PK', SYS: 'PK',
};

export const marketHintFor = (symbol: string) => MARKET_HINT[symbol.toUpperCase()] ?? 'US';

function normalizeQuote(q: Record<string, unknown>): LiveQuote | null {
  const rawSymbol = typeof q.symbol === 'string' ? q.symbol.trim() : '';
  if (!rawSymbol) return null;
  const symbol = rawSymbol.toUpperCase();
  const marketId = String(q.marketId || marketHintFor(symbol));
  const currency = String(q.currency || MARKET_CURRENCY[marketId] || 'USD');
  const found = Boolean(q.found);
  const rawPrice = Number(q.price);
  const price = found && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;
  const rawChange = Number(q.changePercent);
  return {
    symbol,
    name: typeof q.name === 'string' && q.name.trim() ? q.name : symbol,
    price,
    changePercent: price != null && Number.isFinite(rawChange) ? rawChange : 0,
    currency,
    marketId,
    found: found && price != null,
  };
}

/** One-shot ticker validation lookup used by the Add Transaction dialog. */
export async function lookupLiveQuote(symbol: string): Promise<LiveQuote | null> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return null;
  const res = await fetch(`/api/quote?symbols=${encodeURIComponent(sym)}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`quote lookup failed (${res.status})`);
  const data = await res.json();
  const rows = Array.isArray(data?.quotes) ? data.quotes : [];
  const raw = rows.find((row: Record<string, unknown>) =>
    typeof row?.symbol === 'string' && row.symbol.toUpperCase() === sym,
  ) ?? rows[0];
  return raw ? normalizeQuote(raw as Record<string, unknown>) : null;
}

export function useLiveQuotes(symbols: string[]): { quotes: Record<string, LiveQuote>; loading: boolean } {
  const key = [...new Set(symbols.map(s => s.toUpperCase()))].sort().join(',');
  const [quotes, setQuotes] = useState<Record<string, LiveQuote>>({});
  const [loading, setLoading] = useState(true);
  const runRef = useRef(0);

  useEffect(() => {
    const runId = ++runRef.current;
    if (!key) { setLoading(false); return; }
    setLoading(true);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/quote?symbols=${encodeURIComponent(key)}`, {
          signal: AbortSignal.timeout(20000),
        });
        const data = await res.json();
        if (cancelled || runId !== runRef.current) return;
        const next: Record<string, LiveQuote> = {};
        for (const q of Array.isArray(data.quotes) ? data.quotes : []) {
          if (!q || !q.symbol) continue;
          const normalized = normalizeQuote(q as Record<string, unknown>);
          if (normalized) next[normalized.symbol] = normalized;
        }
        setQuotes(next);
      } catch {
        if (!cancelled) setQuotes({});
      } finally {
        if (!cancelled && runId === runRef.current) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [key]);

  return { quotes, loading };
}
