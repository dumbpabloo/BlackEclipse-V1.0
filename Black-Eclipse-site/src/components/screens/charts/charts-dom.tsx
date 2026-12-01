'use client';

// ── Charts › DOM & tape panels (Tradoor-style) ───────────────────────────────
// The right column of the Charts page: a price ladder with the book, bought and
// sold volume per level, and a dense time & sales tape under it. Flat 16px rows,
// 1px separators, mono numerals — the layout a crypto terminal uses, not a card.
//
// Data is real: stored prints from /api/orderflow/trades and, when the venue
// streams one, the latest book from /api/orderflow/depth. A missing book says
// so; it is never synthesised from trades.

import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import type { StoredTrade } from '@/lib/orderflow/footprints';
import { buildLadder, buildTape, summarizeFlow } from '@/lib/orderflow/tape';
import type { DepthFeed } from './charts-orderflow';

const ROW = 'h-4'; // 16px rows, like the terminal
const HEAD = 'h-[18px]';

function fmtPrice(price: number): string {
  if (Math.abs(price) >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (Math.abs(price) >= 1) return price.toFixed(2);
  return price.toFixed(5);
}

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  if (abs >= 1) return value.toFixed(2);
  if (abs >= 0.01) return value.toFixed(4);
  if (abs === 0) return '0';
  return value.toPrecision(2);
}

function clock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '—';
  }
}

export interface DomPanelProps {
  symbol: string;
  timeframe: string;
  trades: StoredTrade[];
  depth: DepthFeed | null;
  loading?: boolean;
  onStudies: () => void;
}

export function DomPanel({ symbol, timeframe, trades, depth, loading = false, onStudies }: DomPanelProps) {
  const ladder = useMemo(() => buildLadder(trades), [trades]);
  const flow = useMemo(() => summarizeFlow(trades), [trades]);

  const rows = useMemo(() => {
    const step = ladder.step > 0 ? ladder.step : 0.01;
    const key = (price: number) => Number((Math.round(price / step) * step).toFixed(10));
    const map = new Map<number, { bid: number; ask: number; bought: number; sold: number }>();
    const get = (price: number) => {
      const k = key(price);
      let row = map.get(k);
      if (!row) {
        row = { bid: 0, ask: 0, bought: 0, sold: 0 };
        map.set(k, row);
      }
      return row;
    };
    if (depth?.available) {
      for (const level of depth.bids ?? []) get(level.price).bid += level.qty;
      for (const level of depth.asks ?? []) get(level.price).ask += level.qty;
    }
    for (const level of ladder.levels) {
      const row = get(level.price);
      row.bought += level.buy;
      row.sold += level.sell;
    }
    const all = [...map.entries()]
      .map(([price, row]) => ({ price, ...row, volume: row.bought + row.sold }))
      .sort((a, b) => b.price - a.price);
    if (all.length === 0) return [];
    // Centre on the last print; show enough rows to fill the panel.
    const last = trades.length ? trades.slice().sort((a, b) => b.ts - a.ts)[0].price : all[0].price;
    let centre = 0;
    let best = Infinity;
    all.forEach((row, i) => {
      const d = Math.abs(row.price - last);
      if (d < best) { best = d; centre = i; }
    });
    const wanted = 14;
    const start = Math.max(0, Math.min(all.length - wanted, centre - Math.floor(wanted / 2)));
    return all.slice(start, start + wanted);
  }, [ladder, depth, trades]);

  const lastPrice = trades.length ? trades.slice().sort((a, b) => b.ts - a.ts)[0].price : null;
  const maxVolume = rows.reduce((m, r) => Math.max(m, r.volume), 0);
  const bestBid = depth?.bids?.length ? Math.max(...depth.bids.map((l) => l.price)) : null;
  const bestAsk = depth?.asks?.length ? Math.min(...depth.asks.map((l) => l.price)) : null;
  const range = rows.length ? { low: rows[rows.length - 1].price, high: rows[0].price } : null;

  return (
    <section className="flex h-full min-h-0 flex-col border-b border-[var(--ct-line)] bg-transparent" aria-label="Depth of market">
      <div className="flex h-[22px] shrink-0 items-center gap-1 border-b border-[var(--ct-line)] px-1.5">
        <span className="font-mono text-[10px] font-bold text-[var(--ct-text)]">{symbol}</span>
        <span className="text-[8px] uppercase tracking-wide text-[var(--ct-dim)]">{timeframe} · dom</span>
        <span className="flex-1" />
        {!depth?.available && <span className="text-[8px] text-[var(--ct-dim)]" title="The venue stores no book snapshot; only traded volume is shown">no book</span>}
        <button type="button" onClick={onStudies} className="px-1 text-[8px] uppercase tracking-wide text-[var(--ct-dim)] hover:text-[var(--ct-text)]">studies</button>
      </div>

      <div className={cn('grid shrink-0 items-center border-b border-[var(--ct-line)] px-1 text-[8px] uppercase tracking-wide text-[var(--ct-dim)]', HEAD)}
        style={{ gridTemplateColumns: '1.05fr .8fr .8fr 1.15fr .8fr .8fr' }}>
        <span className="text-left">Vol</span>
        <span className="text-right">Bids</span>
        <span className="text-right">Sold</span>
        <span className="text-center">Price</span>
        <span className="text-left">Bought</span>
        <span className="text-left">Asks</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {loading && rows.length === 0 ? (
          <p className="px-2 py-3 text-[10px] text-[var(--ct-dim)]">Loading the book…</p>
        ) : rows.length === 0 ? (
          <p className="px-2 py-3 text-[10px] leading-relaxed text-[var(--ct-dim)]">
            No prints for this market. Enable the orderflow collector to fill the DOM and tape.
          </p>
        ) : (
          rows.map((row) => {
            const isLast = lastPrice != null && Math.abs(row.price - lastPrice) < ladder.step / 2;
            const side = row.price >= (bestAsk ?? Infinity) ? 'ask' : row.price <= (bestBid ?? -Infinity) ? 'bid' : '';
            return (
              <div
                key={row.price}
                className={cn('relative grid items-center px-1 font-mono text-[9px] tabular-nums', ROW, isLast && 'bg-amber-500/10')}
                style={{ gridTemplateColumns: '1.05fr .8fr .8fr 1.15fr .8fr .8fr' }}
              >
                <span className="relative flex h-full items-center">
                  <span aria-hidden className="absolute inset-y-[2px] left-0 bg-foreground/20" style={{ width: `${maxVolume > 0 ? (row.volume / maxVolume) * 100 : 0}%` }} />
                  <span className="relative text-[var(--ct-dim)]">{row.volume > 0 ? compact(row.volume) : ''}</span>
                </span>
                <span className="text-right text-emerald-400">{row.bid > 0 ? compact(row.bid) : ''}</span>
                <span className="text-right text-rose-400">{row.sold > 0 ? compact(row.sold) : ''}</span>
                <span className={cn('text-center font-semibold', isLast ? 'text-amber-400' : side === 'bid' ? 'text-emerald-400' : side === 'ask' ? 'text-rose-400' : 'text-[var(--ct-text)]')}>
                  {fmtPrice(row.price)}
                </span>
                <span className="text-left text-emerald-400">{row.bought > 0 ? compact(row.bought) : ''}</span>
                <span className="text-left text-rose-400">{row.ask > 0 ? compact(row.ask) : ''}</span>
              </div>
            );
          })
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0 border-t border-[var(--ct-line)] px-1.5 py-0.5 font-mono text-[8px] text-[var(--ct-dim)]">
        <span><span className="uppercase">Vol</span> {compact(flow.buyVolume + flow.sellVolume)}</span>
        <span><span className="uppercase">Δ</span> <span className={flow.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{flow.delta > 0 ? '+' : flow.delta < 0 ? '−' : ''}{compact(Math.abs(flow.delta))}</span></span>
        {range && <span><span className="uppercase">Range</span> {fmtPrice(range.low)}–{fmtPrice(range.high)}</span>}
        <span><span className="uppercase">Spread</span> {bestBid != null && bestAsk != null ? fmtPrice(Math.max(0, bestAsk - bestBid)) : '—'}</span>
      </div>
    </section>
  );
}

export interface TapePanelProps {
  symbol: string;
  trades: StoredTrade[];
}

export function TapePanel({ symbol, trades }: TapePanelProps) {
  const rows = useMemo(() => buildTape(trades, 200), [trades]);
  const maxNotional = rows.reduce((m, r) => Math.max(m, r.notional), 0);
  return (
    <section className="flex h-full min-h-0 flex-col bg-transparent" aria-label="Time and sales">
      <div className="flex h-[22px] shrink-0 items-center gap-1 border-b border-[var(--ct-line)] px-1.5">
        <span className="font-mono text-[10px] font-bold text-[var(--ct-text)]">{symbol}</span>
        <span className="text-[8px] uppercase tracking-wide text-[var(--ct-dim)]">tape</span>
        <span className="flex-1" />
        <span className="font-mono text-[8px] text-[var(--ct-dim)]">{rows.length ? `${rows.length} prints` : '—'}</span>
      </div>
      <div className={cn('grid shrink-0 grid-cols-[1fr_1fr_.8fr] items-center border-b border-[var(--ct-line)] px-1 text-[8px] uppercase tracking-wide text-[var(--ct-dim)]', HEAD)}>
        <span>Time</span>
        <span className="text-right">Price</span>
        <span className="text-right">Size</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows.length === 0 ? (
          <p className="px-2 py-3 text-[10px] text-[var(--ct-dim)]">Waiting for the next print.</p>
        ) : rows.map((row, i) => {
          const tier = maxNotional > 0 ? row.notional / maxNotional : 0;
          return (
            <div
              key={`${row.ts}-${i}`}
              className={cn('grid grid-cols-[1fr_1fr_.8fr] items-center border-b border-[var(--ct-line)] px-1 font-mono text-[9px] tabular-nums', ROW)}
              style={{ backgroundColor: tier > 0.5 ? 'rgba(46,189,133,0.10)' : tier > 0.25 ? 'rgba(46,189,133,0.05)' : undefined }}
            >
              <span className="text-[var(--ct-dim)]">{clock(row.ts)}</span>
              <span className={cn('text-right', row.side === 'buy' ? 'text-emerald-400' : 'text-rose-400')}>{fmtPrice(row.price)}</span>
              <span className={cn('text-right', tier > 0.5 ? 'font-bold text-[var(--ct-text)]' : 'text-[var(--ct-text)]')}>{compact(row.qty)}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
