'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  Layers,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from '@/lib/icons';
import type {
  OrderFlowSideFilter,
  OrderFlowSnapshot,
  OrderFlowSortMode,
  RankedFlowStock,
} from '@/lib/order-flow/types';
import {
  DEFAULT_ORDER_FLOW_RULES,
  loadOrderFlowAlerts,
  loadOrderFlowRules,
  pickHeroSide,
  reconcileFlowAlerts,
  saveOrderFlowAlerts,
  saveOrderFlowRules,
  type OrderFlowAlert,
  type OrderFlowRules,
} from '@/lib/order-flow/rules-and-alerts';
import { OrderFlowFunnel } from './order-flow-funnel';
import { OrderFlowAlertsPanel } from './order-flow-alerts-panel';
import { OrderFlowRulesPanel } from './order-flow-rules-drawer';

const MARKETS = [
  { id: 'US', label: 'US' },
  { id: 'INDIA', label: 'India (NSE)' },
  { id: 'CRYPTO', label: 'Crypto' },
  { id: 'UK', label: 'UK' },
  { id: 'EUROPE', label: 'Europe' },
  { id: 'JAPAN', label: 'Japan' },
  { id: 'PSX', label: 'PSX' },
] as const;

const SORT_MODES: Array<{ id: OrderFlowSortMode; label: string; hint: string }> = [
  { id: 'SETUP_SCORE', label: 'Setup Score', hint: '60% Flow + 20% Momentum + 20% OB' },
  { id: 'FLOW_SCORE', label: 'Strongest Flow', hint: '5/5 Confluence + Strength Score' },
  { id: 'MAX_GAINS', label: 'Max Gains', hint: 'Largest |% Change| Movers' },
];

function formatPrice(val: number | null, currency: string): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const digits = val >= 1000 ? 1 : val >= 10 ? 2 : 4;
  return `${currency}${val.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatCompact(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '+';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}

function VolumeProfileMini({
  stock,
}: {
  stock: RankedFlowStock;
}) {
  const bins = stock.profile;
  if (!bins.length) {
    return (
      <div className="flex h-20 items-center justify-center rounded-lg border border-white/5 bg-black/20 text-[11px] text-muted-foreground">
        Volume profile unavailable
      </div>
    );
  }

  const maxVol = Math.max(1, ...bins.map((b) => b.volume));
  const minP = bins[0].low;
  const maxP = bins[bins.length - 1].high;
  const span = Math.max(1e-6, maxP - minP);
  const yForPrice = (p: number) => 100 - Math.max(0, Math.min(100, ((p - minP) / span) * 100));

  const ob = stock.actionableOb;
  const ltpY = yForPrice(stock.ltp);
  const vwapY = stock.vwap !== null ? yForPrice(stock.vwap) : null;
  const pocY = stock.poc !== null ? yForPrice(stock.poc) : null;

  return (
    <div className="relative h-24 w-full overflow-hidden rounded-lg border border-white/10 bg-black/25 px-1.5 py-1">
      <svg viewBox="0 0 200 100" preserveAspectRatio="none" className="h-full w-full">
        {/* Actionable Order Block shaded zone */}
        {ob && (
          <rect
            x={0}
            y={Math.min(yForPrice(ob.top), yForPrice(ob.bot))}
            width={200}
            height={Math.max(3, Math.abs(yForPrice(ob.bot) - yForPrice(ob.top)))}
            fill={ob.bull ? 'rgba(16, 185, 129, 0.22)' : 'rgba(244, 63, 94, 0.22)'}
            stroke={ob.bull ? 'rgba(16, 185, 129, 0.65)' : 'rgba(244, 63, 94, 0.65)'}
            strokeWidth={0.8}
          />
        )}

        {/* Volume-at-Price horizontal bars (buy + sell split) */}
        {bins.map((b, i) => {
          const barH = 100 / bins.length;
          const y = 100 - (i + 1) * barH;
          const totalW = (b.volume / maxVol) * 175;
          const buyW = b.volume > 0 ? (b.buyVolume / b.volume) * totalW : 0;
          const sellW = Math.max(0, totalW - buyW);
          return (
            <g key={i}>
              <rect
                x={2}
                y={y + 0.4}
                width={buyW}
                height={Math.max(1, barH - 0.8)}
                fill={b.isPoc ? 'rgba(52, 211, 153, 0.9)' : 'rgba(16, 185, 129, 0.55)'}
                rx={0.5}
              />
              <rect
                x={2 + buyW}
                y={y + 0.4}
                width={sellW}
                height={Math.max(1, barH - 0.8)}
                fill={b.isPoc ? 'rgba(251, 113, 133, 0.9)' : 'rgba(244, 63, 94, 0.5)'}
                rx={0.5}
              />
            </g>
          );
        })}

        {/* POC line */}
        {pocY !== null && (
          <line
            x1={0}
            x2={200}
            y1={pocY}
            y2={pocY}
            stroke="rgba(250, 204, 21, 0.75)"
            strokeWidth={1}
            strokeDasharray="3 2"
          />
        )}

        {/* VWAP line */}
        {vwapY !== null && (
          <line
            x1={0}
            x2={200}
            y1={vwapY}
            y2={vwapY}
            stroke="rgba(56, 189, 248, 0.8)"
            strokeWidth={1}
          />
        )}

        {/* LTP marker */}
        <line
          x1={0}
          x2={200}
          y1={ltpY}
          y2={ltpY}
          stroke="rgba(255, 255, 255, 0.9)"
          strokeWidth={1.2}
        />
        <circle cx={194} cy={ltpY} r={2.8} fill="#ffffff" />
      </svg>

      {/* Legend tags */}
      <div className="pointer-events-none absolute right-1.5 top-1 flex items-center gap-1.5 font-mono text-[9px] text-white/75">
        <span className="text-amber-300">POC</span>
        <span className="text-sky-300">VWAP</span>
        {ob && (
          <span className={ob.bull ? 'text-emerald-300' : 'text-rose-300'}>
            {ob.bull ? 'BUY OB' : 'SELL OB'}
          </span>
        )}
      </div>
    </div>
  );
}

function StockTile({
  stock,
  currency,
  sortMode,
  selected,
  onSelect,
}: {
  stock: RankedFlowStock;
  currency: string;
  sortMode: OrderFlowSortMode;
  selected: boolean;
  onSelect: () => void;
}) {
  const isBull = stock.side === 'BULL';
  const isBear = stock.side === 'BEAR';
  const ringScore = sortMode === 'SETUP_SCORE' ? Math.round(stock.setupScore) : stock.strengthScore;
  const ob = stock.actionableOb;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`glass-card group flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all hover:border-white/25 ${
        selected
          ? 'border-sky-400/60 ring-1 ring-sky-400/40'
          : isBull
            ? 'border-emerald-500/20'
            : isBear
              ? 'border-rose-500/20'
              : 'border-white/10'
      }`}
    >
      {/* Top row: Symbol, Tag, Price & Score */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-mono text-sm font-semibold text-foreground">
              {stock.symbol}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                isBull
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : isBear
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-white/10 text-muted-foreground'
              }`}
            >
              {stock.tag}
            </span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground">{stock.sector}</div>
        </div>

        <div className="flex items-center gap-2 text-right">
          <div className="font-mono">
            <div className="text-xs font-semibold tabular-nums text-foreground">
              {formatPrice(stock.ltp, currency)}
            </div>
            <div
              className={`flex items-center justify-end gap-0.5 text-[11px] tabular-nums ${
                stock.chgPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {stock.chgPct >= 0 ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
              {stock.chgPct >= 0 ? '+' : ''}
              {stock.chgPct.toFixed(2)}%
            </div>
          </div>

          <div
            className={`flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-full border font-mono text-xs font-bold tabular-nums ${
              ringScore >= 70
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                : ringScore >= 45
                  ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                  : 'border-white/15 bg-white/5 text-muted-foreground'
            }`}
            title={sortMode === 'SETUP_SCORE' ? 'Setup Score (0–100)' : 'Flow Strength (0–100)'}
          >
            {ringScore}
          </div>
        </div>
      </div>

      {/* 5 Confluence Pips + Buy% */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1" title="5-Signal Flow Confluence">
          {stock.confluence.checks.map((c) => (
            <span
              key={c.key}
              title={`${c.label}: ${c.state}`}
              className={`h-2 w-4 rounded-sm ${
                c.dir > 0
                  ? 'bg-emerald-400'
                  : c.dir < 0
                    ? 'bg-rose-400'
                    : 'bg-white/20'
              }`}
            />
          ))}
          <span className="ml-1 font-mono text-[10px] text-muted-foreground">
            {stock.agree}/{stock.confluence.n}
          </span>
        </div>

        <div className="font-mono text-[10px] tabular-nums text-muted-foreground">
          Buy {stock.buyPct !== null ? `${stock.buyPct.toFixed(0)}%` : '—'} · CVD{' '}
          {formatCompact(stock.cvd)}
        </div>
      </div>

      {/* Volume-at-Price Mini Profile */}
      <VolumeProfileMini stock={stock} />

      {/* Actionable Order Block footer */}
      {ob ? (
        <div
          className={`flex items-center justify-between rounded-lg border px-2 py-1 font-mono text-[10px] ${
            ob.status === 'IN_ZONE'
              ? ob.bull
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
              : 'border-white/10 bg-white/5 text-muted-foreground'
          }`}
        >
          <span className="font-semibold">
            {ob.status.replace('_', ' ')} · {formatPrice(ob.bot, currency)}–
            {formatPrice(ob.top, currency)}
          </span>
          <span className="tabular-nums">
            {ob.distPct === 0 ? '0.0%' : `${ob.distPct.toFixed(2)}%`} · Q{ob.quality}
          </span>
        </div>
      ) : (
        <div className="flex items-center justify-between rounded-lg border border-white/5 bg-white/[0.02] px-2 py-1 font-mono text-[10px] text-muted-foreground">
          <span>No actionable OB within 1.5%</span>
          <span>VWAP {formatPrice(stock.vwap, currency)}</span>
        </div>
      )}
    </button>
  );
}

export function OrderFlowScreen() {
  const [market, setMarket] = useState<string>('US');
  const [interval, setInterval] = useState<'5m' | '15m'>('5m');
  const [sortMode, setSortMode] = useState<OrderFlowSortMode>('SETUP_SCORE');
  const [sideFilter, setSideFilter] = useState<OrderFlowSideFilter>('ALL');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');
  const [query, setQuery] = useState<string>('');
  const [snapshot, setSnapshot] = useState<OrderFlowSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<'terminal' | 'edge'>('terminal');
  const [rulesOpen, setRulesOpen] = useState<boolean>(false);
  const [rules, setRules] = useState<OrderFlowRules>(DEFAULT_ORDER_FLOW_RULES);
  const [alerts, setAlerts] = useState<OrderFlowAlert[]>([]);

  useEffect(() => {
    setRules(loadOrderFlowRules());
    setAlerts(loadOrderFlowAlerts());
  }, []);

  const updateRules = useCallback((next: OrderFlowRules) => {
    setRules(next);
    saveOrderFlowRules(next);
  }, []);

  const loadSnapshot = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          market,
          interval,
          sort: sortMode,
          limit: '24',
        });
        if (forceRefresh) params.set('refresh', '1');
        const res = await fetch(`/api/order-flow?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as OrderFlowSnapshot;
        setSnapshot(data);
        setAlerts((prev) => {
          const next = reconcileFlowAlerts(prev, data.rankedStocks, data.market, loadOrderFlowRules());
          saveOrderFlowAlerts(next);
          return next;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load order flow');
      } finally {
        setLoading(false);
      }
    },
    [market, interval, sortMode],
  );

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  // Auto-poll timer driven by Terminal Rules
  useEffect(() => {
    if (!rules.pollIntervalSec || rules.pollIntervalSec <= 0) return;
    const id = window.setInterval(() => {
      void loadSnapshot(true);
    }, rules.pollIntervalSec * 1000);
    return () => window.clearInterval(id);
  }, [rules.pollIntervalSec, loadSnapshot]);

  const filteredStocks = useMemo(() => {
    if (!snapshot) return [];
    const q = query.trim().toLowerCase();
    const ignoreSet = new Set(rules.ignoreSymbols);
    const watchSet = new Set(rules.watchlist);
    const list = snapshot.rankedStocks.filter((s) => {
      if (ignoreSet.has(s.symbol.toUpperCase())) return false;
      if (rules.minPrice > 0 && s.ltp < rules.minPrice) return false;
      if (sideFilter !== 'ALL' && s.side !== sideFilter) return false;
      if (sectorFilter !== 'ALL' && s.sector !== sectorFilter) return false;
      if (q && !s.symbol.toLowerCase().includes(q) && !s.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    if (watchSet.size > 0) {
      list.sort(
        (a, b) =>
          Number(watchSet.has(b.symbol.toUpperCase())) -
          Number(watchSet.has(a.symbol.toUpperCase())),
      );
    }
    return list;
  }, [snapshot, sideFilter, sectorFilter, query, rules]);

  const heroBull = useMemo(() => pickHeroSide(filteredStocks, 'BULL', 3, 2), [filteredStocks]);
  const heroBear = useMemo(() => pickHeroSide(filteredStocks, 'BEAR', 3, 2), [filteredStocks]);
  const heroSet = useMemo(
    () => new Set([...heroBull, ...heroBear].map((s) => s.symbol)),
    [heroBull, heroBear],
  );
  const mosaicStocks = useMemo(
    () => filteredStocks.filter((s) => !heroSet.has(s.symbol)),
    [filteredStocks, heroSet],
  );

  const selectedStock = useMemo(
    () => snapshot?.rankedStocks.find((s) => s.symbol === selectedSymbol) ?? null,
    [snapshot, selectedSymbol],
  );

  const currency = snapshot?.currency ?? '$';

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      {/* Header & Controls */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 p-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-400/30 bg-emerald-500/10 text-emerald-300">
            <Activity size={18} />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-foreground">
              Order Flow &amp; Order Block Terminal
            </h1>
            <p className="text-[11px] text-muted-foreground">
              5-Signal Confluence (VWAP · POC · Buy% · CVD · Momentum) + Volume-at-Price OB Zones
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Market selector */}
          <select
            aria-label="Market"
            value={market}
            onChange={(e) => {
              setMarket(e.target.value);
              setSectorFilter('ALL');
              setSelectedSymbol(null);
            }}
            className="rounded-lg border border-white/15 bg-black/30 px-2.5 py-1.5 text-xs text-foreground outline-none"
          >
            {MARKETS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          {/* Timeframe toggle */}
          <div className="flex rounded-lg border border-white/15 bg-black/30 p-0.5 text-xs">
            {(['5m', '15m'] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setInterval(tf)}
                className={`rounded-md px-2 py-1 font-mono text-[11px] transition ${
                  interval === tf
                    ? 'bg-white/15 font-semibold text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Sort Mode pills */}
          <div className="flex rounded-lg border border-white/15 bg-black/30 p-0.5 text-xs">
            {SORT_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                title={m.hint}
                onClick={() => setSortMode(m.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] transition ${
                  sortMode === m.id
                    ? 'bg-sky-500/25 font-medium text-sky-200'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* View switcher: Terminal vs Alerts & Edge */}
          <div className="flex rounded-lg border border-white/15 bg-black/30 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveView('terminal')}
              className={`rounded-md px-2.5 py-1 text-[11px] transition ${
                activeView === 'terminal'
                  ? 'bg-white/15 font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Terminal
            </button>
            <button
              type="button"
              onClick={() => setActiveView('edge')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] transition ${
                activeView === 'edge'
                  ? 'bg-amber-500/20 font-medium text-amber-200'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Bell size={11} />
              Alerts &amp; Edge
              {alerts.length > 0 && (
                <span className="rounded bg-white/15 px-1 font-mono text-[9px]">
                  {alerts.length}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setRulesOpen((v) => !v)}
            className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition ${
              rulesOpen
                ? 'border-sky-400/50 bg-sky-500/15 text-sky-200'
                : 'border-white/15 bg-white/5 text-foreground hover:bg-white/10'
            }`}
          >
            <Settings size={13} />
            Rules
          </button>

          <button
            type="button"
            onClick={() => void loadSnapshot(true)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs text-foreground transition hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            {rules.pollIntervalSec > 0 ? `${rules.pollIntervalSec}s` : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Terminal Rules Drawer */}
      {rulesOpen && (
        <OrderFlowRulesPanel
          rules={rules}
          onChange={updateRules}
          onClose={() => setRulesOpen(false)}
        />
      )}

      {/* Big Money Flow Funnel (OPEN 0.0% -> NOW) */}
      {snapshot && filteredStocks.length > 0 && (
        <OrderFlowFunnel
          stocks={filteredStocks}
          topBull={snapshot.topBull}
          topBear={snapshot.topBear}
          sortMode={sortMode}
          selectedSymbol={selectedSymbol}
          onSelectSymbol={(sym) =>
            setSelectedSymbol((prev) => (prev === sym ? null : sym))
          }
        />
      )}

      {/* 5-Stage Funnel Summary Strip */}
      {snapshot && (
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-5">
          <div className="glass-card rounded-xl border border-white/10 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Universe Scanned
            </div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
              {snapshot.analyzedCount}
              <span className="ml-1 text-xs font-normal text-muted-foreground">
                / {snapshot.universeCount}
              </span>
            </div>
          </div>

          <div className="glass-card rounded-xl border border-white/10 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Bull / Bear Split
            </div>
            <div className="mt-1 flex items-center gap-2 font-mono text-lg font-semibold tabular-nums">
              <span className="flex items-center gap-1 text-emerald-400">
                <TrendingUp size={14} /> {snapshot.summary.bullCount}
              </span>
              <span className="text-white/20">/</span>
              <span className="flex items-center gap-1 text-rose-400">
                <TrendingDown size={14} /> {snapshot.summary.bearCount}
              </span>
            </div>
          </div>

          <div className="glass-card rounded-xl border border-white/10 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Strong Confluence (4+/5)
            </div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-sky-300">
              {snapshot.summary.strongConfluenceCount}
            </div>
          </div>

          <div className="glass-card rounded-xl border border-white/10 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Active Order Blocks
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono text-lg font-semibold tabular-nums">
              <span>{snapshot.summary.activeObCount}</span>
              <span className="text-[11px] font-normal text-emerald-300">
                ({snapshot.summary.inZoneCount} in zone)
              </span>
            </div>
          </div>

          <div className="glass-card rounded-xl border border-white/10 p-2.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Tape Source
            </div>
            <div className="mt-1 flex flex-wrap gap-1 font-mono text-[10px]">
              {snapshot.dataSourceBreakdown.INTRADAY_5M > 0 && (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                  5m: {snapshot.dataSourceBreakdown.INTRADAY_5M}
                </span>
              )}
              {snapshot.dataSourceBreakdown.INTRADAY_15M > 0 && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                  15m: {snapshot.dataSourceBreakdown.INTRADAY_15M}
                </span>
              )}
              {snapshot.dataSourceBreakdown.JDDS_DAILY > 0 && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                  Daily: {snapshot.dataSourceBreakdown.JDDS_DAILY}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-white/15 bg-black/25 p-0.5 text-xs">
          {(['ALL', 'BULL', 'BEAR'] as const).map((side) => (
            <button
              key={side}
              type="button"
              onClick={() => setSideFilter(side)}
              className={`rounded-md px-2.5 py-1 text-[11px] transition ${
                sideFilter === side
                  ? side === 'BULL'
                    ? 'bg-emerald-500/20 font-medium text-emerald-300'
                    : side === 'BEAR'
                      ? 'bg-rose-500/20 font-medium text-rose-300'
                      : 'bg-white/15 font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {side === 'ALL' ? 'All Sides' : side === 'BULL' ? 'Bullish' : 'Bearish'}
            </button>
          ))}
        </div>

        <select
          aria-label="Sector filter"
          value={sectorFilter}
          onChange={(e) => setSectorFilter(e.target.value)}
          className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-foreground outline-none"
        >
          <option value="ALL">All Sectors</option>
          {(snapshot?.sectors ?? []).map((sec) => (
            <option key={sec} value={sec}>
              {sec}
            </option>
          ))}
        </select>

        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter symbol or name..."
            className="w-full rounded-lg border border-white/15 bg-black/25 py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-white/30"
          />
        </div>
      </div>

      {/* Main Content + Inspector */}
      {activeView === 'edge' ? (
        <OrderFlowAlertsPanel
          alerts={alerts}
          currency={currency}
          onClearAlerts={() => {
            setAlerts([]);
            saveOrderFlowAlerts([]);
          }}
          onSelectSymbol={(sym) => {
            setSelectedSymbol(sym);
            setActiveView('terminal');
          }}
        />
      ) : error ? (
        <div className="glass-card flex items-center gap-2 rounded-xl border border-rose-500/30 p-4 text-xs text-rose-300">
          <ShieldAlert size={16} />
          <span>Order Flow feed error: {error}</span>
        </div>
      ) : loading && !snapshot ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="glass-card h-52 animate-pulse rounded-xl border border-white/10 bg-white/[0.03]"
            />
          ))}
        </div>
      ) : filteredStocks.length === 0 ? (
        <div className="glass-card flex flex-col items-center justify-center gap-2 rounded-xl border border-white/10 p-10 text-center">
          <Layers size={24} className="text-muted-foreground" />
          <div className="text-sm font-medium text-foreground">
            UNAVAILABLE — No order-flow setups for this filter
          </div>
          <p className="max-w-md text-xs text-muted-foreground">
            No priced assets matched the selected market ({market}) and filters. Try switching
            markets or clearing the sector/side filter.
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
          <div
            className={`flex flex-col gap-3 ${
              selectedStock ? 'lg:col-span-8' : 'lg:col-span-12'
            }`}
          >
            {/* Top 3 Bullish & Top 3 Bearish Hero Picks (max 2 per sector) */}
            {(heroBull.length > 0 || heroBear.length > 0) && (
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {heroBull.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between px-0.5 font-mono text-[10px] uppercase tracking-wider text-emerald-300">
                      <span>Top Bullish Picks (max 2/sector)</span>
                      <span>{heroBull.length} active</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                      {heroBull.map((stock) => (
                        <StockTile
                          key={stock.symbol}
                          stock={stock}
                          currency={currency}
                          sortMode={sortMode}
                          selected={stock.symbol === selectedSymbol}
                          onSelect={() =>
                            setSelectedSymbol((prev) =>
                              prev === stock.symbol ? null : stock.symbol,
                            )
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}

                {heroBear.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between px-0.5 font-mono text-[10px] uppercase tracking-wider text-rose-300">
                      <span>Top Bearish Picks (max 2/sector)</span>
                      <span>{heroBear.length} active</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                      {heroBear.map((stock) => (
                        <StockTile
                          key={stock.symbol}
                          stock={stock}
                          currency={currency}
                          sortMode={sortMode}
                          selected={stock.symbol === selectedSymbol}
                          onSelect={() =>
                            setSelectedSymbol((prev) =>
                              prev === stock.symbol ? null : stock.symbol,
                            )
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Remaining Universe Mosaic */}
            {mosaicStocks.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="px-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  Universe Mosaic ({mosaicStocks.length})
                </div>
                <div
                  className={`grid auto-rows-max grid-cols-1 gap-3 md:grid-cols-2 ${
                    selectedStock ? '' : 'xl:grid-cols-3'
                  }`}
                >
                  {mosaicStocks.map((stock) => (
                    <StockTile
                      key={stock.symbol}
                      stock={stock}
                      currency={currency}
                      sortMode={sortMode}
                      selected={stock.symbol === selectedSymbol}
                      onSelect={() =>
                        setSelectedSymbol((prev) =>
                          prev === stock.symbol ? null : stock.symbol,
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Inspector Panel */}
          {selectedStock && (
            <aside className="glass-card flex h-fit flex-col gap-3 rounded-xl border border-white/15 p-3.5 lg:sticky lg:top-0 lg:col-span-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-mono text-base font-bold text-foreground">
                      {selectedStock.symbol}
                    </h2>
                    <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px]">
                      {selectedStock.tag}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {selectedStock.name} · {selectedStock.sector}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSymbol(null)}
                  className="rounded-md p-1 text-muted-foreground hover:bg-white/10 hover:text-foreground"
                >
                  <X size={14} />
                </button>
              </div>

              {/* Key Metrics */}
              <div className="grid grid-cols-2 gap-2 font-mono text-xs">
                <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                  <div className="text-[10px] text-muted-foreground">Setup / Strength</div>
                  <div className="mt-0.5 font-semibold">
                    {selectedStock.setupScore.toFixed(1)} / {selectedStock.strengthScore}
                  </div>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                  <div className="text-[10px] text-muted-foreground">VWAP / POC</div>
                  <div className="mt-0.5 font-semibold">
                    {formatPrice(selectedStock.vwap, currency)} ·{' '}
                    {formatPrice(selectedStock.poc, currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                  <div className="text-[10px] text-muted-foreground">Value Area (70%)</div>
                  <div className="mt-0.5 font-semibold">
                    {formatPrice(selectedStock.val, currency)}–
                    {formatPrice(selectedStock.vah, currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                  <div className="text-[10px] text-muted-foreground">Buy% / CVD</div>
                  <div className="mt-0.5 font-semibold">
                    {selectedStock.buyPct !== null ? `${selectedStock.buyPct.toFixed(1)}%` : '—'} ·{' '}
                    {formatCompact(selectedStock.cvd)}
                  </div>
                </div>
              </div>

              {/* 5 Confluence Checks */}
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                  5-Signal Confluence ({selectedStock.agree}/{selectedStock.confluence.n})
                </div>
                <div className="flex flex-col gap-1">
                  {selectedStock.confluence.checks.map((c) => (
                    <div
                      key={c.key}
                      className="flex items-center justify-between rounded-md border border-white/5 bg-black/20 px-2 py-1 font-mono text-[11px]"
                    >
                      <span>{c.label}</span>
                      <span
                        className={
                          c.dir > 0
                            ? 'text-emerald-400'
                            : c.dir < 0
                              ? 'text-rose-400'
                              : 'text-muted-foreground'
                        }
                      >
                        {c.state}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Detected Order Blocks */}
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                  Detected Order Blocks ({selectedStock.orderBlocks.length})
                </div>
                {selectedStock.orderBlocks.length === 0 ? (
                  <div className="rounded-lg border border-white/5 bg-black/20 p-2.5 text-xs text-muted-foreground">
                    No structural order blocks detected on current window.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {selectedStock.orderBlocks.map((ob, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-white/10 bg-black/25 p-2 font-mono text-[11px]"
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className={
                              ob.bull
                                ? 'font-semibold text-emerald-300'
                                : 'font-semibold text-rose-300'
                            }
                          >
                            {ob.action} OB · {ob.status.replace('_', ' ')}
                          </span>
                          <span className="text-muted-foreground">
                            Q{ob.quality} · {ob.str}× ATR
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-foreground">
                          <span>
                            Zone: {formatPrice(ob.bot, currency)}–{formatPrice(ob.top, currency)}
                          </span>
                          <span className="text-muted-foreground">
                            Stop: {formatPrice(ob.refStop, currency)}
                          </span>
                        </div>
                        {ob.qualityNotes.length > 0 && (
                          <div className="mt-1 text-[10px] text-amber-300/90">
                            Notes: {ob.qualityNotes.join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
