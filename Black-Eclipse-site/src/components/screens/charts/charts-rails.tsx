'use client';

// ── Charts page rails and status bar ─────────────────────────────────────────
// Left: the symbol rail (watchlist + quick add). Right: the studies rail —
// indicators always, orderflow studies only when the runtime reports trade or
// depth capability (never a dead toggle). Bottom: the honesty strip that names
// the data source, freshness and the last bar it actually holds.

import React, { useState } from 'react';
import { Plus, Star, Trash2, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { getAllIndicators } from '@/lib/chart/indicators/registry';
import { flattenPaneTree, type ChartPaneNode, type ChartsStudies } from '@/lib/charts/layout';

export interface SymbolRailProps {
  items: Array<{ symbol: string; favorite?: boolean; price?: number | null; changePercent?: number; currency?: string }>;
  activeSymbol: string;
  onPick: (symbol: string) => void;
  onAdd: (symbol: string) => void;
  onRemove: (symbol: string) => void;
  onToggleFavorite: (symbol: string) => void;
  onClose: () => void;
}

export function SymbolRail({
  items, activeSymbol, onPick, onAdd, onRemove, onToggleFavorite, onClose,
}: SymbolRailProps) {
  const [draft, setDraft] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const symbol = draft.trim().toUpperCase();
    if (!symbol) return;
    onAdd(symbol);
    setDraft('');
  };

  return (
    <aside className="glass-card flex h-full min-h-0 flex-col rounded-xl border border-white/5">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="text-[10px] font-medium tracking-normal text-muted-foreground">Symbols</h2>
        <button
          type="button"
          onClick={onClose}
          title="Hide symbol rail"
          className="rounded p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground md:hidden"
        >
          <X size={12} />
        </button>
      </div>
      <form onSubmit={submit} className="flex gap-1 px-2 pb-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value.toUpperCase())}
          placeholder="Add symbol"
          aria-label="Add symbol to the rail"
          className="min-w-0 flex-1 rounded-lg border border-white/10 bg-background/60 px-2 py-1 font-mono text-[11px] outline-none focus:border-white/25"
        />
        <button
          type="submit"
          title="Add symbol"
          className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/60 text-muted-foreground hover:text-foreground"
        >
          <Plus size={13} />
        </button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {items.length === 0 && (
          <p className="px-2 py-3 text-[10px] leading-relaxed text-muted-foreground/70">
            The rail is empty. Add a symbol above or pick one in the header.
          </p>
        )}
        {items.map((item) => {
          const active = item.symbol === activeSymbol;
          return (
            <div
              key={item.symbol}
              className={cn(
                'group flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors',
                active ? 'bg-foreground/10' : 'hover:bg-accent/50',
              )}
            >
              <button
                type="button"
                onClick={() => onToggleFavorite(item.symbol)}
                title={item.favorite ? 'Unfavourite' : 'Favourite'}
                className={cn(
                  'rounded p-1',
                  item.favorite ? 'text-amber-400' : 'text-muted-foreground/40 hover:text-muted-foreground',
                )}
              >
                <Star size={10} />
              </button>
              <button
                type="button"
                onClick={() => onPick(item.symbol)}
                className={cn(
                  'min-w-0 flex-1 py-0.5 text-left',
                  active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="flex items-baseline justify-between gap-1">
                  <span className="truncate font-mono text-[11px] font-semibold">{item.symbol}</span>
                  {item.price != null && item.price > 0 && (
                    <span className="shrink-0 font-mono text-[10px] tabular-nums">
                      {item.price >= 1000
                        ? item.price.toLocaleString(undefined, { maximumFractionDigits: 2 })
                        : item.price.toFixed(item.price < 1 ? 6 : 2)}
                    </span>
                  )}
                </span>
                {(item.changePercent != null || item.currency) && (
                  <span className="flex items-baseline justify-between gap-1 text-[10px]">
                    <span className="truncate text-muted-foreground/55">{item.currency ?? ''}</span>
                    {item.changePercent != null && (
                      <span
                        className={cn(
                          'shrink-0 font-mono tabular-nums',
                          item.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400',
                        )}
                      >
                        {item.changePercent >= 0 ? '+' : ''}
                        {item.changePercent.toFixed(2)}%
                      </span>
                    )}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => onRemove(item.symbol)}
                title="Remove"
                className="rounded p-1 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground hover:text-rose-400"
              >
                <Trash2 size={10} />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

export interface OrderflowCapability {
  trades: boolean;
  depth: boolean;
  reason?: string | null;
}

export interface StudiesRailProps {
  /** Public orderflow venue used by live tape/depth (default binance). */
  venue?: string;
  onVenueChange?: (venue: string) => void;
  /** Surface pane tree with reorder/collapse/remove controls. */
  paneTree?: ChartPaneNode[];
  onMovePane?: (id: string, direction: -1 | 1) => void;
  onTogglePane?: (id: string) => void;
  onRemovePane?: (id: string) => void;
  onReorderPane?: (sourceId: string, targetId: string) => void;
  onSideBySidePanes?: () => void;
  onStackPanes?: () => void;
  activeIndicators: string[];
  /** Current settings per active indicator id. */
  indicatorSettings?: Record<string, Record<string, number | string | boolean>>;
  studies: ChartsStudies;
  /** null while unknown, or when the orderflow runtime is not connected. */
  capability: OrderflowCapability | null;
  onToggleIndicator: (id: string) => void;
  onUpdateIndicator?: (id: string, key: string, value: number) => void;
  onToggleStudy: (key: keyof ChartsStudies) => void;
  onClose: () => void;
}

export function StudiesRail({
  activeIndicators, indicatorSettings = {}, studies, capability,
  onToggleIndicator, onUpdateIndicator, onToggleStudy, onClose,
  venue = 'binance', onVenueChange,
  paneTree = [], onMovePane, onTogglePane, onRemovePane, onReorderPane,
  onSideBySidePanes, onStackPanes,
}: StudiesRailProps) {
  const surfaceLeaves = flattenPaneTree(paneTree);
  const [draggedPane, setDraggedPane] = useState<string | null>(null);
  const active = new Set(activeIndicators);
  const indicators = getAllIndicators();

  return (
    <aside className="glass-card flex h-full min-h-0 flex-col rounded-xl border border-white/5">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="text-[10px] font-medium tracking-normal text-muted-foreground">Studies</h2>
        <button
          type="button"
          onClick={onClose}
          title="Hide studies rail"
          className="rounded p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground md:hidden"
        >
          <X size={12} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <p className="px-2 pb-1 text-[10px] font-semibold tracking-normal text-muted-foreground/60">
          Indicators
        </p>
        {indicators.map((def) => {
          const isActive = active.has(def.id);
          const numeric = def.inputs.filter((input) => input.type === 'number').slice(0, 2);
          const settings = indicatorSettings[def.id] ?? {};
          return (
            <div key={def.id} className="mb-0.5">
              <button
                type="button"
                onClick={() => onToggleIndicator(def.id)}
                title={def.description}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left transition-colors',
                  isActive ? 'bg-accent/60 text-foreground' : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                )}
              >
                <span className="truncate text-[11px]">{def.name}</span>
                <span
                  aria-hidden
                  className={cn('h-2.5 w-2.5 shrink-0 rounded-sm border', isActive ? 'border-emerald-400 bg-emerald-400/80' : 'border-white/15')}
                />
              </button>
              {isActive && numeric.length > 0 && onUpdateIndicator && (
                <div className="flex flex-wrap gap-1 px-2 pb-1 pt-0.5">
                  {numeric.map((input) => (
                    <label key={input.key} className="flex items-center gap-1 text-[10px] text-muted-foreground/70">
                      <span>{input.label}</span>
                      <input
                        type="number"
                        min={input.min}
                        max={input.max}
                        step={input.step}
                        value={Number(settings[input.key] ?? input.default)}
                        onChange={(event) => {
                          const value = Number(event.target.value);
                          if (Number.isFinite(value)) onUpdateIndicator(def.id, input.key, value);
                        }}
                        className="w-14 rounded border border-white/10 bg-background/60 px-1 py-0.5 font-mono text-[10px] text-foreground outline-none focus:border-white/25"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        <p className="mt-3 px-2 pb-1 text-[10px] font-semibold tracking-normal text-muted-foreground/60">
          Orderflow
        </p>
        {onVenueChange ? (
          <label className="mx-2 mb-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
            <span>Live venue</span>
            <select
              value={venue}
              onChange={(e) => onVenueChange(e.target.value)}
              aria-label="Orderflow live venue"
              className="rounded-md border border-border/30 bg-background/60 px-1.5 py-0.5 font-mono text-[10px] outline-none focus:border-border"
            >
              {['binance', 'bybit', 'okx', 'mexc', 'hyperliquid'].map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </select>
          </label>
        ) : null}
        {capability?.trades || capability?.depth ? (
          <>
            <StudyToggle label="Footprint" disabled={!capability.trades} on={studies.footprint} onClick={() => onToggleStudy('footprint')} />
            <StudyToggle label="Volume profile" disabled={!capability.trades} on={studies.profile} onClick={() => onToggleStudy('profile')} />
            <StudyToggle label="TPO / initial balance" disabled={!capability.trades} on={studies.tpo} onClick={() => onToggleStudy('tpo')} />
            <StudyToggle label="Big trades" disabled={!capability.trades} on={studies.bigTrades} onClick={() => onToggleStudy('bigTrades')} />
            <StudyToggle label="DOM ladder" disabled={!capability.depth} on={studies.dom} onClick={() => onToggleStudy('dom')} />
            <StudyToggle label="Time & sales" disabled={!capability.trades} on={studies.tape} onClick={() => onToggleStudy('tape')} />
            <StudyToggle label="Depth heatmap" disabled={!capability.depth} on={studies.heatmap} onClick={() => onToggleStudy('heatmap')} />
            <StudyToggle label="Liquidations" disabled={false} on={studies.liquidations} onClick={() => onToggleStudy('liquidations')} />
          </>
        ) : (
          <p className="px-2 pb-2 text-[10px] leading-relaxed text-muted-foreground/70">
            Trade and depth studies appear here when this instrument&apos;s venue reports orderflow data.
            Price, volume and indicators work on every chart.
          </p>
        )}
        {surfaceLeaves.length > 0 ? (
          <div className="border-t border-border/20 px-2 py-2">
            <p className="mb-1 flex items-center justify-between gap-1 text-[10px] font-medium tracking-normal text-muted-foreground">
              <span>Surface panes</span>
              <span className="flex items-center gap-0.5">
                {onSideBySidePanes && (
                  <button
                    type="button"
                    onClick={onSideBySidePanes}
                    disabled={surfaceLeaves.length < 2}
                    title="Lay all surface panes side by side (horizontal split)"
                    aria-label="Side by side panes"
                    className="rounded px-1 text-[9px] text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-30"
                  >
                    Side by side
                  </button>
                )}
                {onStackPanes && (
                  <button
                    type="button"
                    onClick={onStackPanes}
                    title="Stack surface panes vertically"
                    aria-label="Stack panes"
                    className="rounded px-1 text-[9px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  >
                    Stack
                  </button>
                )}
              </span>
            </p>
            <div className="space-y-1">
              {surfaceLeaves.map((leaf, index) => (
                <div
                  key={leaf.id}
                  draggable={Boolean(onReorderPane)}
                  onDragStart={(e) => {
                    setDraggedPane(leaf.id);
                    try { e.dataTransfer.setData('text/plain', leaf.id); e.dataTransfer.effectAllowed = 'move'; } catch { /* synthetic */ }
                  }}
                  onDragOver={(e) => { if (onReorderPane) e.preventDefault(); }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const source = draggedPane || e.dataTransfer.getData('text/plain');
                    if (source && source !== leaf.id) onReorderPane?.(source, leaf.id);
                    setDraggedPane(null);
                  }}
                  onDragEnd={() => setDraggedPane(null)}
                  title={onReorderPane ? 'Drag to reorder pane' : undefined}
                  className={cn(
                    'flex items-center gap-1 rounded-lg bg-white/[0.03] px-1.5 py-1',
                    draggedPane === leaf.id && 'opacity-60 ring-1 ring-white/20',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-foreground/80">
                    {leaf.title || leaf.surface || leaf.id}
                  </span>
                  <button
                    type="button"
                    title="Move pane up"
                    aria-label={`Move ${leaf.title || leaf.id} up`}
                    disabled={index === 0}
                    onClick={() => onMovePane?.(leaf.id, -1)}
                    className="rounded px-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-30"
                  >↑</button>
                  <button
                    type="button"
                    title="Move pane down"
                    aria-label={`Move ${leaf.title || leaf.id} down`}
                    disabled={index === surfaceLeaves.length - 1}
                    onClick={() => onMovePane?.(leaf.id, 1)}
                    className="rounded px-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-30"
                  >↓</button>
                  <button
                    type="button"
                    title={leaf.collapsed ? 'Expand pane' : 'Collapse pane'}
                    aria-label={leaf.collapsed ? `Expand ${leaf.title || leaf.id}` : `Collapse ${leaf.title || leaf.id}`}
                    aria-pressed={Boolean(leaf.collapsed)}
                    onClick={() => onTogglePane?.(leaf.id)}
                    className="rounded px-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  >{leaf.collapsed ? '▸' : '▾'}</button>
                  <button
                    type="button"
                    title="Remove pane"
                    aria-label={`Remove ${leaf.title || leaf.id}`}
                    onClick={() => onRemovePane?.(leaf.id)}
                    className="rounded px-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  >×</button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

function StudyToggle({ label, on, disabled, onClick }: { label: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={disabled ? 'This venue does not report the required data' : undefined}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11px] transition-colors',
        disabled
          ? 'cursor-not-allowed text-muted-foreground/40'
          : on
            ? 'bg-accent/60 text-foreground'
            : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground',
      )}
    >
      <span className="truncate">{label}</span>
      <span aria-hidden className={cn('h-2.5 w-2.5 shrink-0 rounded-sm border', on ? 'border-emerald-400 bg-emerald-400/80' : 'border-white/15')} />
    </button>
  );
}

export interface ChartsStatusBarProps {
  source: string | null;
  timeframe: string;
  barCount: number;
  lastBarTime: number | null;
  loading: boolean;
  error: string | null;
  updatedAt: number | null;
  /** Stored footprint columns the canvas has (0 = no prints in the window). */
  footprintColumns?: number;
}

function fmtTime(ms: number | null): string {
  if (ms == null) return '—';
  try {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

export function ChartsStatusBar({
  source, timeframe, barCount, lastBarTime, loading, error, updatedAt, footprintColumns = 0,
}: ChartsStatusBarProps) {
  const ageSec = updatedAt != null ? Math.max(0, Math.round((Date.now() - updatedAt) / 1000)) : null;
  return (
    <footer className="glass-card-subtle flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--ct-line)] px-2 py-0.5 text-[10px] tracking-normal text-[var(--ct-dim)]">
      <span className="font-mono tracking-wide">{source ?? 'source unknown'}</span>
      <span aria-hidden>·</span>
      <span>{timeframe}</span>
      <span aria-hidden>·</span>
      <span>{barCount.toLocaleString()} bars</span>
      <span aria-hidden>·</span>
      <span className={footprintColumns > 0 ? 'text-emerald-400/80' : undefined}>
        FP {footprintColumns > 0 ? footprintColumns : '—'}
      </span>
      <span aria-hidden>·</span>
      <span>last {fmtTime(lastBarTime)}</span>
      {ageSec != null && (
        <>
          <span aria-hidden>·</span>
          <span>updated {ageSec}s ago</span>
        </>
      )}
      {loading && <span className="text-sky-400">loading…</span>}
      {error && <span className="text-amber-400">no series — {error}</span>}
      <span className="ml-auto hidden sm:inline">1–7 timeframe · + − zoom · 0 reset · L live</span>
    </footer>
  );
}
