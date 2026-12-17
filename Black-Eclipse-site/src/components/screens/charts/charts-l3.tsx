'use client';

// Free L3 / per-order queue inspector backed by the Coinbase Exchange public
// level-3 book endpoint (/api/orderflow/l3). Individual resting orders with
// order ids and sizes; never fabricated, explicit unavailable state on failure.

import React, { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { priceQueues, type L3BookSnapshot } from '@/lib/orderflow/l3-book';

function fmtPrice(price: number): string {
  return price >= 1000 ? price.toLocaleString(undefined, { maximumFractionDigits: 2 }) : price.toFixed(price < 1 ? 5 : 2);
}

function fmtSize(size: number): string {
  if (size >= 1000) return `${(size / 1000).toFixed(1)}k`;
  return size >= 1 ? size.toFixed(3) : size.toPrecision(3);
}

export function L3BookPanel({ symbol }: { symbol: string }) {
  const [data, setData] = useState<L3BookSnapshot | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(`/api/orderflow/l3?symbol=${encodeURIComponent(symbol)}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then((next: L3BookSnapshot) => { if (!cancelled) setData(next); })
        .catch((err) => {
          if (cancelled) return;
          setData({
            available: false, source: 'coinbase-l3', product: symbol, ts: Date.now(), sequence: null,
            bids: [], asks: [], bidLevels: 0, askLevels: 0, bidOrders: 0, askOrders: 0,
            bestBid: null, bestAsk: null, spread: null,
            reason: err instanceof Error ? err.message : 'L3 book unavailable',
          });
        });
    };
    load();
    const timer = setInterval(load, 4_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [symbol]);

  const askQueues = useMemo(() => (data?.available ? priceQueues(data.asks, 'ask').slice(0, 12) : []), [data]);
  const bidQueues = useMemo(() => (data?.available ? priceQueues(data.bids, 'bid').slice(0, 12) : []), [data]);
  const maxSize = Math.max(1, ...askQueues.map((q) => q.size), ...bidQueues.map((q) => q.size));

  const row = (side: 'ask' | 'bid', price: number, size: number, orders: L3BookSnapshot['asks']) => {
    const key = `${side}-${price}`;
    const open = expanded === key;
    const pct = Math.max(2, (size / maxSize) * 100);
    return (
      <React.Fragment key={key}>
        <button
          type="button"
          onClick={() => setExpanded(open ? null : key)}
          aria-expanded={open}
          title={`${orders.length} resting order${orders.length === 1 ? '' : 's'} at ${fmtPrice(price)}`}
          className="relative grid w-full grid-cols-[1fr_auto_auto] items-center gap-1 border-b border-[var(--ct-line)] px-1.5 py-[1px] text-left font-mono text-[10px] tabular-nums"
        >
          <span
            className={cn('absolute inset-y-0', side === 'ask' ? 'left-0 bg-rose-500/15' : 'right-0 bg-emerald-500/15')}
            style={{ width: `${pct}%` }}
          />
          <span className={cn('relative', side === 'ask' ? 'text-rose-400' : 'text-emerald-400')}>{fmtPrice(price)}</span>
          <span className="relative text-[var(--ct-text)]">{fmtSize(size)}</span>
          <span className="relative text-[var(--ct-dim)]">{orders.length}o</span>
        </button>
        {open && (
          <div className="border-b border-[var(--ct-line)] bg-white/[0.02] px-2 py-1 font-mono text-[9px] text-[var(--ct-dim)]">
            {orders.map((order) => (
              <div key={order.orderId} className="flex items-center justify-between gap-2">
                <span className="truncate">{order.orderId}</span>
                <span className="text-[var(--ct-text)]">{fmtSize(order.size)}</span>
              </div>
            ))}
          </div>
        )}
      </React.Fragment>
    );
  };

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="L3 order book" data-l3-panel>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ct-line)] px-2 py-1 text-[10px]">
        <span className="font-medium text-[var(--ct-text)]">L3 queue · Coinbase</span>
        {data?.available ? (
          <span className="font-mono text-[9px] text-[var(--ct-dim)]">
            {data.bidOrders + data.askOrders} orders · {data.bidLevels + data.askLevels} levels · spread {data.spread != null ? fmtPrice(data.spread) : '—'}
          </span>
        ) : (
          <span className="text-[9px] text-[var(--ct-dim)]">{data ? 'UNAVAILABLE' : 'Loading…'}</span>
        )}
      </div>
      {!data ? (
        <p className="px-2 py-3 text-[10px] text-[var(--ct-dim)]">Loading L3 book…</p>
      ) : !data.available ? (
        <p className="px-2 py-3 text-[10px] text-[var(--ct-dim)]">{data.reason ?? 'No L3 book for this symbol (Coinbase lists crypto pairs only).'}</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid grid-cols-[1fr_auto_auto] border-b border-[var(--ct-line)] px-1.5 py-0.5 text-[9px] text-[var(--ct-dim)]">
            <span>Price</span><span className="text-right">Size</span><span className="text-right">Orders</span>
          </div>
          {[...askQueues].reverse().map((q) => row('ask', q.price, q.size, q.orders))}
          <div className="flex items-center justify-between border-y border-[var(--ct-line)] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[9px] text-[var(--ct-dim)]">
            <span>mid {data.bestBid != null && data.bestAsk != null ? fmtPrice((data.bestBid + data.bestAsk) / 2) : '—'}</span>
            <span>seq {data.sequence ?? '—'}</span>
          </div>
          {bidQueues.map((q) => row('bid', q.price, q.size, q.orders))}
        </div>
      )}
    </section>
  );
}
