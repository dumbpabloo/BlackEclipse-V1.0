'use client';

// ── Charts › orderflow dock ──────────────────────────────────────────────────
// The right-hand flowsurface-style panel: taker tape, price ladder, TPO profile
// and big prints. Every table is computed from stored prints (`/api/orderflow/
// trades`); the ladder prefers a real book snapshot (`/api/orderflow/depth`) and
// says so when the venue streams no depth. No row is ever fabricated.

import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { X } from '@/lib/icons';
import type { StoredTrade } from '@/lib/orderflow/footprints';
import {
  bigPrints,
  buildLadder,
  buildTape,
  buildTpo,
  summarizeFlow,
  valueArea,
  type ValueArea,
} from '@/lib/orderflow/tape';
import {
  summarizeLiquidations,
  type Liquidation,
  type LiquidationSummary,
} from '@/lib/orderflow/liquidations';
import { L3BookPanel } from './charts-l3';

export type OrderflowTab = 'tape' | 'ladder' | 'tpo' | 'big' | 'values' | 'liq' | 'depth' | 'l3';

export interface DepthLevel { price: number; qty: number }
export interface DepthFeed {
  available: boolean;
  ts?: number;
  venue?: string | null;
  bids?: DepthLevel[];
  asks?: DepthLevel[];
  spread?: number | null;
  mid?: number | null;
  reason?: string;
}

export interface OrderflowPanelProps {
  symbol: string;
  timeframe: string;
  trades: StoredTrade[];
  depth: DepthFeed | null;
  liquidations?: Liquidation[];
  liqError?: string | null;
  tab: OrderflowTab;
  capability: { trades: boolean; depth: boolean } | null;
  loading?: boolean;
  reason?: string | null;
  onTab: (tab: OrderflowTab) => void;
  onClose: () => void;
  onOpenStudies: () => void;
}

const TAB_LABELS: Array<{ id: OrderflowTab; label: string }> = [
  { id: 'tape', label: 'Tape' },
  { id: 'ladder', label: 'Ladder' },
  { id: 'tpo', label: 'TPO' },
  { id: 'big', label: 'Big' },
  { id: 'values', label: 'Values' },
  { id: 'liq', label: 'Liq' },
  { id: 'depth', label: 'Depth' },
  { id: 'l3', label: 'L3' },
];

function fmtPrice(price: number): string {
  if (price >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return price.toFixed(price < 1 ? 5 : 2);
}

function fmtQty(qty: number): string {
  if (qty >= 1_000_000) return `${(qty / 1_000_000).toFixed(2)}M`;
  if (qty >= 1_000) return `${(qty / 1_000).toFixed(1)}k`;
  return qty >= 10 ? qty.toFixed(0) : qty.toFixed(2);
}

function fmtMoney(value: number): string {
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}k`;
  return `$${value.toFixed(0)}`;
}

function fmtClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '—';
  }
}

export function OrderflowPanel({
  symbol, timeframe, trades, depth, liquidations = [], liqError = null, tab, capability, loading = false, reason = null,
  onTab, onClose, onOpenStudies,
}: OrderflowPanelProps) {
  const flow = useMemo(() => summarizeFlow(trades), [trades]);
  const tape = useMemo(() => buildTape(trades, 120), [trades]);
  const ladder = useMemo(() => buildLadder(trades, { maxLevels: 40 }), [trades]);
  const tpo = useMemo(() => buildTpo(trades), [trades]);
  const big = useMemo(() => bigPrints(trades, 100_000, 40), [trades]);
  const values = useMemo(() => valueArea(buildLadder(trades)), [trades]);
  const liq = useMemo(() => summarizeLiquidations(liquidations), [liquidations]);

  return (
    <aside className="glass-card flex h-full min-h-0 flex-col border border-white/[0.04]">
      <div className="flex items-center justify-between px-2.5 pb-1 pt-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h2 className="truncate font-mono text-[11px] font-semibold text-foreground">{symbol}</h2>
          <span className="shrink-0 text-[10px] tracking-wide text-muted-foreground/60">
            {timeframe} orderflow
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenStudies}
            title="Indicator and study settings"
            className="rounded px-1 py-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            Studies
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Hide orderflow panel"
            className="rounded p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            <X size={11} />
          </button>
        </div>
      </div>

      {/* Flow summary: cumulative delta + buy share, the panel's headline. */}
      <div className="mx-2 mb-1.5 rounded-sm border border-white/[0.04] bg-background/35 px-2 py-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10px] tracking-normal text-muted-foreground/60">Delta</span>
          <span
            className={cn(
              'font-mono text-[12px] font-semibold tabular-nums',
              flow.delta > 0 ? 'text-emerald-400' : flow.delta < 0 ? 'text-rose-400' : 'text-muted-foreground'
            )}
          >
            {flow.delta > 0 ? '+' : ''}{fmtQty(flow.delta)}
          </span>
        </div>
        <div className="mt-1 flex h-1 overflow-hidden rounded-full bg-rose-500/50" aria-hidden>
          <span className="h-full bg-emerald-400/80" style={{ width: `${Math.round(flow.buyShare * 100)}%` }} />
        </div>
        <div className="mt-0.5 flex justify-between font-mono text-[10px] text-muted-foreground/60">
          <span className="text-emerald-400/80">B {fmtQty(flow.buyVolume)}</span>
          <span>{flow.prints.toLocaleString()} prints</span>
          <span className="text-rose-400/80">S {fmtQty(flow.sellVolume)}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-0.5 px-2 pb-1" role="tablist" aria-label="Orderflow study">
        {TAB_LABELS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            onClick={() => onTab(entry.id)}
            className={cn(
              'min-w-0 rounded-md px-1 py-0.5 text-[10px] font-semibold tracking-wide transition-colors',
              tab === entry.id
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground/70 hover:bg-accent/50 hover:text-foreground'
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {tab === 'l3' ? (
          <L3BookPanel symbol={symbol} />
        ) : !capability?.trades ? (
          <Unavailable text={reason ?? 'No stored prints for this symbol. Enable the orderflow collector to fill this panel.'} />
        ) : loading && trades.length === 0 ? (
          <p className="px-2 py-3 text-[10px] text-muted-foreground/70">Loading prints…</p>
        ) : tab === 'tape' ? (
          <TapeTable rows={tape} />
        ) : tab === 'ladder' ? (
          <LadderTable ladder={ladder} depth={depth} />
        ) : tab === 'tpo' ? (
          <TpoTable tpo={tpo} />
        ) : tab === 'big' ? (
          <BigTable rows={big} />
        ) : tab === 'values' ? (
          <ValuesTable value={values} />
        ) : tab === 'liq' ? (
          <LiquidationTable rows={liquidations} summary={liq} error={liqError} />
        ) : depth?.available ? (
          <div>
            <div className="flex items-center justify-between px-1 pb-1 text-[10px] tracking-wide text-muted-foreground/55">
              <span>book snapshot</span>
              <span>{depth.ts ? fmtClock(depth.ts) : 'latest'}</span>
            </div>
            <BookLadder depth={depth} />
            <p className="px-1 pt-1 text-[10px] leading-snug text-muted-foreground/45">
              One stored snapshot. A historical depth heatmap needs a depth-history store; this pane never interpolates one.
            </p>
          </div>
        ) : (
          <Unavailable text="The depth heatmap needs stored book snapshots. This venue streams no depth, so no heatmap is drawn." />
        )}
      </div>
    </aside>
  );
}

function Unavailable({ text }: { text: string }) {
  return (
    <div className="mx-1 mt-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2 py-2 text-[10px] leading-relaxed text-amber-300/80">
      {text}
    </div>
  );
}

function TapeTable({ rows }: { rows: ReturnType<typeof buildTape> }) {
  if (rows.length === 0) return <Unavailable text="No prints in this window." />;
  return (
    <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
      <thead className="sticky top-0 bg-background/80 text-muted-foreground/60 backdrop-blur">
        <tr>
          <th className="px-1 py-0.5 text-left font-medium">time</th>
          <th className="px-1 py-0.5 text-right font-medium">price</th>
          <th className="px-1 py-0.5 text-right font-medium">size</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.ts}-${index}`} className="border-t border-white/[0.03]">
            <td className="px-1 py-[1px] text-muted-foreground/55">{fmtClock(row.ts)}</td>
            <td className={cn('px-1 py-[1px] text-right', row.side === 'buy' ? 'text-emerald-400' : 'text-rose-400')}>
              {fmtPrice(row.price)}
            </td>
            <td className="px-1 py-[1px] text-right text-foreground/80">{fmtQty(row.qty)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LadderTable({
  ladder, depth,
}: {
  ladder: ReturnType<typeof buildLadder>;
  depth: DepthFeed | null;
}) {
  const book = Boolean(depth?.available && (depth.asks?.length || depth.bids?.length));
  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1 text-[10px] tracking-wide text-muted-foreground/55">
        <span>{book ? 'book' : 'taker volume · window'}</span>
        <span>price</span>
      </div>
      {book ? (
        <BookLadder depth={depth!} />
      ) : ladder.levels.length === 0 ? (
        <Unavailable text="No prints to build a ladder. Depth is also unavailable for this venue." />
      ) : (
        <div>
          {ladder.levels.map((level) => {
            const buyShare = level.total > 0 ? level.buy / level.total : 0.5;
            const isPoc = ladder.poc != null && level.price === ladder.poc;
            return (
              <div
                key={level.price}
                className={cn(
                  'relative flex items-center justify-between px-1 py-[1px] font-mono text-[10px] tabular-nums',
                  isPoc && 'bg-amber-400/10'
                )}
              >
                <span
                  aria-hidden
                  className="absolute inset-y-0 left-0 bg-emerald-400/15"
                  style={{ width: `${buyShare * 100}%` }}
                />
                <span className="relative text-emerald-400/80">{level.buy > 0 ? fmtQty(level.buy) : ''}</span>
                <span className={cn('relative', isPoc ? 'text-amber-300' : 'text-foreground/85')}>
                  {fmtPrice(level.price)}
                </span>
                <span className="relative text-rose-400/80">{level.sell > 0 ? fmtQty(level.sell) : ''}</span>
              </div>
            );
          })}
        </div>
      )}
      <p className="px-1 pt-1 text-[10px] leading-snug text-muted-foreground/45">
        {book ? 'Latest stored book snapshot.' : 'Aggregated taker volume by price. No book snapshot is stored for this venue.'}
      </p>
    </div>
  );
}

function BookLadder({ depth }: { depth: DepthFeed }) {
  const asks = [...(depth.asks ?? [])].sort((a, b) => b.price - a.price);
  const bids = [...(depth.bids ?? [])].sort((a, b) => b.price - a.price);
  const max = Math.max(1, ...[...asks, ...bids].map((level) => level.qty));
  const row = (level: DepthLevel, side: 'ask' | 'bid') => (
    <div key={`${side}-${level.price}`} className="relative flex items-center justify-between px-1 py-[1px] font-mono text-[10px] tabular-nums">
      <span
        aria-hidden
        className={cn('absolute inset-y-0', side === 'ask' ? 'left-0 bg-rose-500/15' : 'right-0 bg-emerald-500/15')}
        style={{ width: `${(level.qty / max) * 100}%` }}
      />
      <span className={cn('relative', side === 'ask' ? 'text-rose-400' : 'text-emerald-400')}>{fmtPrice(level.price)}</span>
      <span className="relative text-foreground/75">{fmtQty(level.qty)}</span>
    </div>
  );
  return (
    <div>
      {asks.map((level) => row(level, 'ask'))}
      <div className="my-0.5 flex items-center justify-between border-y border-white/10 px-1 py-[2px] font-mono text-[10px]">
        <span className="text-muted-foreground/60">spread</span>
        <span className="text-foreground/85">{depth.spread != null ? fmtPrice(depth.spread) : '—'}</span>
      </div>
      {bids.map((level) => row(level, 'bid'))}
    </div>
  );
}

function TpoTable({ tpo }: { tpo: ReturnType<typeof buildTpo> }) {
  if (tpo.levels.length === 0) return <Unavailable text="No prints to build a TPO profile." />;
  const max = Math.max(1, ...tpo.levels.map((level) => level.count));
  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1 text-[10px] tracking-wide text-muted-foreground/55">
        <span>{tpo.periods} × 30m periods</span>
        <span>{fmtPrice(tpo.step)} step</span>
      </div>
      {tpo.levels.map((level) => {
        const inValue = tpo.valueLow != null && tpo.valueHigh != null && level.price <= tpo.valueHigh && level.price >= tpo.valueLow;
        const isPoc = tpo.poc != null && level.price === tpo.poc;
        return (
          <div key={level.price} className="relative flex items-center justify-between px-1 py-[1px] font-mono text-[10px] tabular-nums">
            <span
              aria-hidden
              className={cn('absolute inset-y-0 left-0', isPoc ? 'bg-amber-400/25' : inValue ? 'bg-sky-400/15' : 'bg-foreground/10')}
              style={{ width: `${(level.count / max) * 100}%` }}
            />
            <span className={cn('relative', isPoc ? 'text-amber-300' : 'text-foreground/80')}>{level.count}</span>
            <span className="relative text-muted-foreground/70">{fmtPrice(level.price)}</span>
          </div>
        );
      })}
      <p className="px-1 pt-1 text-[10px] leading-snug text-muted-foreground/45">
        POC {tpo.poc != null ? fmtPrice(tpo.poc) : '—'} · value {tpo.valueLow != null ? fmtPrice(tpo.valueLow) : '—'}–{tpo.valueHigh != null ? fmtPrice(tpo.valueHigh) : '—'}
      </p>
    </div>
  );
}

function BigTable({ rows }: { rows: ReturnType<typeof bigPrints> }) {
  if (rows.length === 0) {
    return <Unavailable text="No prints at or above $100k notional in this window." />;
  }
  return (
    <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
      <thead className="sticky top-0 bg-background/80 text-muted-foreground/60 backdrop-blur">
        <tr>
          <th className="px-1 py-0.5 text-left font-medium">time</th>
          <th className="px-1 py-0.5 text-right font-medium">price</th>
          <th className="px-1 py-0.5 text-right font-medium">notional</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.ts}-${index}`} className="border-t border-white/[0.03]">
            <td className="px-1 py-[1px] text-muted-foreground/55">{fmtClock(row.ts)}</td>
            <td className={cn('px-1 py-[1px] text-right', row.side === 'buy' ? 'text-emerald-400' : 'text-rose-400')}>
              {fmtPrice(row.price)}
            </td>
            <td className="px-1 py-[1px] text-right text-foreground/80">{fmtMoney(row.notional)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ValuesTable({ value }: { value: ValueArea }) {
  if (value.levels.length === 0) return <Unavailable text="No prints to build value areas." />;
  const max = value.levels.reduce((m, level) => Math.max(m, level.total), 0) || 1;
  const hvn = new Set(value.hvn.map((level) => level.price));
  const lvn = new Set(value.lvn.map((level) => level.price));
  const rows = value.levels.slice().sort((a, b) => b.total - a.total).slice(0, 16);
  return (
    <div>
      <div className="mx-1 mb-1 grid grid-cols-3 gap-1 rounded border border-white/5 bg-background/30 px-1.5 py-1 font-mono text-[10px]">
        <span><span className="block text-[10px] text-muted-foreground/55">POC</span><span className="text-amber-300">{value.poc != null ? fmtPrice(value.poc) : '—'}</span></span>
        <span className="text-center"><span className="block text-[10px] text-muted-foreground/55">VAH</span><span className="text-sky-300">{value.vah != null ? fmtPrice(value.vah) : '—'}</span></span>
        <span className="text-right"><span className="block text-[10px] text-muted-foreground/55">VAL</span><span className="text-sky-300">{value.val != null ? fmtPrice(value.val) : '—'}</span></span>
      </div>
      <div className="flex items-center justify-between px-1 pb-1 text-[10px] tracking-wide text-muted-foreground/55">
        <span>highest volume nodes</span>
        <span>{fmtQty(value.total)} traded</span>
      </div>
      {rows.map((level) => {
        const share = level.total / max;
        const isPoc = value.poc != null && level.price === value.poc;
        const tag = isPoc ? 'POC' : hvn.has(level.price) ? 'HVN' : lvn.has(level.price) ? 'LVN' : '';
        return (
          <div key={level.price} className="relative flex items-center justify-between px-1 py-[1px] font-mono text-[10px] tabular-nums">
            <span aria-hidden className="absolute inset-y-0 left-0 bg-sky-400/15" style={{ width: `${share * 100}%` }} />
            <span className={cn('relative w-8 shrink-0 text-[10px]', isPoc ? 'text-amber-300' : tag === 'HVN' ? 'text-emerald-400/80' : 'text-muted-foreground/45')}>{tag}</span>
            <span className="relative flex-1 text-right text-emerald-400/80">{level.buy > 0 ? fmtQty(level.buy) : ''}</span>
            <span className={cn('relative w-[62px] text-center', isPoc ? 'text-amber-300' : 'text-foreground/85')}>{fmtPrice(level.price)}</span>
            <span className="relative w-12 text-right text-rose-400/80">{level.sell > 0 ? fmtQty(level.sell) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

function LiquidationTable({
  rows, summary, error,
}: {
  rows: Liquidation[];
  summary: LiquidationSummary;
  error: string | null;
}) {
  return (
    <div>
      <div className="mx-1 mb-1 flex items-center justify-between rounded border border-white/5 bg-background/30 px-1.5 py-1 font-mono text-[10px]">
        <span className="text-emerald-400">L {fmtMoney(summary.longNotional)}</span>
        <span className="text-[10px] text-muted-foreground/55">{summary.count} events</span>
        <span className="text-rose-400">S {fmtMoney(summary.shortNotional)}</span>
      </div>
      {error ? (
        <Unavailable text={error} />
      ) : rows.length === 0 ? (
        <Unavailable text="Waiting for the next liquidation on the public Binance futures stream. Nothing is simulated." />
      ) : (
        <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
          <thead className="sticky top-0 bg-background/80 text-muted-foreground/60 backdrop-blur">
            <tr>
              <th className="px-1 py-0.5 text-left font-medium">time</th>
              <th className="px-1 py-0.5 text-left font-medium">side</th>
              <th className="px-1 py-0.5 text-right font-medium">price</th>
              <th className="px-1 py-0.5 text-right font-medium">notional</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 80).map((row) => (
              <tr key={row.id} className="border-t border-white/[0.03]">
                <td className="px-1 py-[1px] text-muted-foreground/55">{fmtClock(row.ts)}</td>
                <td className={cn('px-1 py-[1px]', row.side === 'long' ? 'text-emerald-400' : 'text-rose-400')}>
                  {row.side === 'long' ? 'LONG' : 'SHORT'}
                </td>
                <td className="px-1 py-[1px] text-right text-foreground/80">{fmtPrice(row.price)}</td>
                <td className="px-1 py-[1px] text-right text-foreground/80">{fmtMoney(row.notional)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
