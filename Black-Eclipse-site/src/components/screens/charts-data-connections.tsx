'use client';

// Free data connections for Charts & Orderflow.
//
// Lists every no-key data source the Charts page uses (live crypto venues,
// Deribit/CBOE options, Coinbase L3 full book, chart OHLCV feeds) and lets the
// operator test each endpoint live from the Settings modal. Tests hit the
// app's own API routes, which proxy the public sources; results are explicit
// (OK / UNAVAILABLE + reason) and never fabricated.

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, Globe, Loader2, RefreshCcw } from '@/lib/icons';
import { cn } from '@/lib/utils';

export type FreeConnectionKind = 'stream' | 'options' | 'l3' | 'bars';

export interface FreeConnectionDef {
  id: string;
  label: string;
  kind: FreeConnectionKind;
  source: string;
  endpoint: string;
  description: string;
}

export const FREE_DATA_CONNECTIONS: FreeConnectionDef[] = [
  {
    id: 'binance', label: 'Binance live', kind: 'stream', source: 'binance',
    endpoint: '/api/orderflow/live?symbol=BTCUSDT&venue=binance&limit=20',
    description: 'Public trades + depth snapshots for crypto charts, footprint, profile and DOM.',
  },
  {
    id: 'bybit', label: 'Bybit live', kind: 'stream', source: 'bybit',
    endpoint: '/api/orderflow/live?symbol=BTCUSDT&venue=bybit&limit=20',
    description: 'Public trades + depth snapshots (no key).',
  },
  {
    id: 'okx', label: 'OKX live', kind: 'stream', source: 'okx',
    endpoint: '/api/orderflow/live?symbol=BTCUSDT&venue=okx&limit=20',
    description: 'Public trades + depth snapshots (no key).',
  },
  {
    id: 'mexc', label: 'MEXC live', kind: 'stream', source: 'mexc',
    endpoint: '/api/orderflow/live?symbol=BTCUSDT&venue=mexc&limit=20',
    description: 'Public trades + depth snapshots (no key).',
  },
  {
    id: 'hyperliquid', label: 'Hyperliquid live', kind: 'stream', source: 'hyperliquid',
    endpoint: '/api/orderflow/live?symbol=BTCUSDT&venue=hyperliquid&limit=20',
    description: 'Public trades + L2 book via Hyperliquid POST endpoints (no key).',
  },
  {
    id: 'deribit-options', label: 'Deribit options (crypto)', kind: 'options', source: 'deribit-public',
    endpoint: '/api/orderflow/options?symbol=BTC',
    description: 'Live crypto option chain, IV, open interest and last option trades.',
  },
  {
    id: 'cboe-options', label: 'CBOE options (US equities, delayed)', kind: 'options', source: 'cboe-delayed',
    endpoint: '/api/orderflow/options?symbol=AAPL',
    description: 'Delayed US equity option chain with bid/ask/last, IV, Greeks and OI.',
  },
  {
    id: 'coinbase-l3', label: 'Coinbase L3 full book', kind: 'l3', source: 'coinbase-l3',
    endpoint: '/api/orderflow/l3?symbol=BTC',
    description: 'Per-order resting orders with order ids (level-3 queue inspector).',
  },
  {
    id: 'binance-bars', label: 'Binance OHLCV bars', kind: 'bars', source: 'binance',
    endpoint: '/api/price-history?symbol=BTC&market=CRYPTO&range=1d&interval=1m',
    description: 'Crypto OHLCV including 1s/1m bases for resampled timeframes.',
  },
  {
    id: 'yahoo-bars', label: 'Yahoo Finance chart bars', kind: 'bars', source: 'yfinance',
    endpoint: '/api/price-history?symbol=AAPL&market=US&range=5d&interval=15m',
    description: 'Equity/FX/crypto OHLCV chart fallback (no key, unofficial).',
  },
];

/** Normalize an API payload into { ok, message } for the status row. */
export function summarizeConnectionResponse(def: FreeConnectionDef, json: unknown): { ok: boolean; message: string } {
  const data = (json ?? {}) as Record<string, unknown>;
  if (def.kind === 'stream') {
    const available = data.available === true;
    const trades = Array.isArray(data.trades) ? data.trades.length : 0;
    const depth = data.depth ? 'depth ok' : 'no depth';
    if (!available) return { ok: false, message: String(data.reason ?? 'venue returned no prints') };
    return { ok: trades > 0, message: `${trades} prints · ${depth} · ${String(data.venue ?? def.source)}` };
  }
  if (def.kind === 'options') {
    const available = data.available === true;
    if (!available) return { ok: false, message: String(data.reason ?? 'options feed unavailable') };
    const chain = Array.isArray(data.chain) ? data.chain.length : 0;
    const flow = Array.isArray(data.flow) ? data.flow.length : 0;
    const source = String(data.source ?? def.source);
    if (chain === 0) return { ok: false, message: `${source}: empty chain` };
    return { ok: true, message: `${chain} contracts · ${flow} flow prints · ${source}` };
  }
  if (def.kind === 'l3') {
    const available = data.available === true;
    if (!available) return { ok: false, message: String(data.reason ?? 'L3 book unavailable') };
    const bids = Number(data.bidOrders ?? 0);
    const asks = Number(data.askOrders ?? 0);
    return { ok: bids + asks > 0, message: `${bids + asks} orders · ${bids} bids / ${asks} asks · ${String(data.product ?? '')}` };
  }
  const series = Array.isArray(data.series) ? data.series.length : 0;
  if (series === 0) return { ok: false, message: `no bars (${String(data.source ?? 'none')})` };
  return { ok: true, message: `${series} bars · ${String(data.source ?? 'unknown')} · ${String(data.interval ?? '')}` };
}

interface ConnectionResult {
  state: 'idle' | 'testing' | 'ok' | 'fail';
  message: string;
  latencyMs: number | null;
}

const INITIAL: Record<string, ConnectionResult> = {};

export function ChartsDataConnectionsPanel() {
  const [results, setResults] = useState<Record<string, ConnectionResult>>(INITIAL);

  const testOne = useCallback(async (def: FreeConnectionDef) => {
    setResults((prev) => ({ ...prev, [def.id]: { state: 'testing', message: 'Testing…', latencyMs: null } }));
    const started = Date.now();
    try {
      const res = await fetch(def.endpoint, { cache: 'no-store' });
      const json = await res.json().catch(() => ({}));
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        setResults((prev) => ({ ...prev, [def.id]: { state: 'fail', message: `HTTP ${res.status}`, latencyMs } }));
        return;
      }
      const summary = summarizeConnectionResponse(def, json);
      setResults((prev) => ({
        ...prev,
        [def.id]: { state: summary.ok ? 'ok' : 'fail', message: summary.message, latencyMs },
      }));
    } catch (err) {
      setResults((prev) => ({
        ...prev,
        [def.id]: {
          state: 'fail',
          message: err instanceof Error ? err.message : 'request failed',
          latencyMs: Date.now() - started,
        },
      }));
    }
  }, []);

  const testAll = useCallback(() => {
    void Promise.all(FREE_DATA_CONNECTIONS.map((def) => testOne(def)));
  }, [testOne]);

  useEffect(() => {
    testAll();
  }, [testAll]);

  const okCount = FREE_DATA_CONNECTIONS.filter((def) => results[def.id]?.state === 'ok').length;
  const doneCount = FREE_DATA_CONNECTIONS.filter((def) => results[def.id]?.state === 'ok' || results[def.id]?.state === 'fail').length;

  return (
    <div className="space-y-3" data-free-data-connections>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">
          Free, no-key data sources used by Charts &amp; Orderflow. Opening this panel tests each connection live.
          {' '}
          <span className="font-mono text-foreground/80">{okCount}/{FREE_DATA_CONNECTIONS.length} online</span>
          {doneCount < FREE_DATA_CONNECTIONS.length ? ' · testing…' : ''}
        </p>
        <button
          type="button"
          onClick={testAll}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:bg-white/[0.08] cursor-pointer"
        >
          <RefreshCcw size={12} /> Test all
        </button>
      </div>

      <div className="space-y-2">
        {FREE_DATA_CONNECTIONS.map((def) => {
          const result = results[def.id] ?? { state: 'idle', message: 'Not tested', latencyMs: null };
          return (
            <div
              key={def.id}
              data-connection-id={def.id}
              className="glass-card-subtle flex items-start justify-between gap-3 rounded-xl border border-border/20 px-3 py-2.5"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  className={cn(
                    'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full',
                    result.state === 'ok' && 'bg-emerald-500/20 text-emerald-400',
                    result.state === 'fail' && 'bg-rose-500/20 text-rose-400',
                    (result.state === 'testing' || result.state === 'idle') && 'bg-white/10 text-muted-foreground',
                  )}
                >
                  {result.state === 'testing' ? (
                    <Loader2 size={10} className="animate-spin" />
                  ) : result.state === 'ok' ? (
                    <Check size={10} />
                  ) : result.state === 'fail' ? (
                    <AlertCircle size={10} />
                  ) : (
                    <Globe size={10} />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-semibold text-foreground">{def.label}</span>
                    <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300">
                      no key
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">{def.description}</p>
                  <p className="mt-0.5 truncate font-mono text-[9px] text-muted-foreground/60">{def.endpoint}</p>
                  <p
                    className={cn(
                      'mt-1 text-[10px]',
                      result.state === 'ok' ? 'text-emerald-300' : result.state === 'fail' ? 'text-rose-300' : 'text-muted-foreground',
                    )}
                  >
                    {result.message}
                    {result.latencyMs != null ? ` · ${result.latencyMs} ms` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void testOne(def)}
                disabled={result.state === 'testing'}
                className="shrink-0 rounded-lg border border-white/10 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:opacity-40 cursor-pointer"
              >
                Test
              </button>
            </div>
          );
        })}
      </div>

      <p className="text-[10px] leading-relaxed text-muted-foreground/70">
        All sources above are public endpoints requiring no API keys. Options from Deribit are live crypto contracts;
        CBOE US equity options are delayed (~15 min). Quote-quality/execution for trading still requires a broker account.
      </p>
    </div>
  );
}
