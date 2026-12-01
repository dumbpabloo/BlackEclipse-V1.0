'use client';

// ── SymbolSelector — reusable JDdS-backed instrument picker ──────────────────
// Autocompletes against the full JDDS universe (/api/quote?q=) and lets the user
// choose a symbol + market. Shared by the workspace toolbar, chart panels, the
// watchlist panel and the AI panel so symbol picking behaves identically
// everywhere. Also the drag SOURCE for dragging a symbol onto a chart panel.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { popularSymbols, searchLocalCatalog, type CatalogSuggestion } from '@/lib/chart/symbol-catalog';
import { binanceSymbol } from '@/lib/chart/providers/binance-klines';

export interface SymbolSuggestion {
  symbol: string;
  name: string;
  marketId: string;
  currency?: string;
  price?: number;
}

export interface SymbolSelectorProps {
  /** Compact trigger style (icon + input) for dense toolbars. */
  compact?: boolean;
  placeholder?: string;
  /** Initial query text. */
  value?: string;
  autoFocus?: boolean;
  /** Show the market chip on each suggestion. */
  showMarket?: boolean;
  onPick: (symbol: string, market: string) => void;
  /** Fired on Enter with no highlighted suggestion. */
  onSubmit?: (symbol: string) => void;
  className?: string;
  /** Render the results inline (no portal) — useful inside drawers. */
  inline?: boolean;
  /** Market the chart is on, used when Enter charts a typed symbol. */
  marketHint?: string;
}

/**
 * Search JDDS for instruments. Debounced + abortable; returns [] on failure so
 * the caller can keep its previous list.
 */
export function useSymbolSearch(query: string): { suggestions: SymbolSuggestion[]; loading: boolean } {
  const [suggestions, setSuggestions] = useState<SymbolSuggestion[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 1) { setSuggestions([]); return; }
    const controller = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`/api/quote?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : { suggestions: [] }))
        .then((j: { suggestions?: SymbolSuggestion[] }) => {
          if (!controller.signal.aborted) setSuggestions(j.suggestions ?? []);
        })
        .catch(() => { /* keep previous */ })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 160);
    return () => { controller.abort(); clearTimeout(t); };
  }, [query]);

  return { suggestions, loading };
}

export function SymbolSelector({
  compact = false, placeholder = 'Symbol', value = '', autoFocus, showMarket = true,
  onPick, onSubmit, className, inline = false, marketHint = 'US',
}: SymbolSelectorProps) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // A combobox must not open itself on mount: the initial value is already a
  // symbol, and searching it would cover the chart with a dropdown.
  const [touched, setTouched] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const { suggestions: remote, loading } = useSymbolSearch(query);
  // JDDS first, then the local catalog, deduped. Crypto pairs and a fresh
  // install's popular names stay findable even when the vault is thin.
  const suggestions = useMemo(() => {
    const local = searchLocalCatalog(query);
    const seen = new Set<string>();
    const merged: SymbolSuggestion[] = [];
    for (const row of [...local, ...remote]) {
      const key = `${row.symbol.toUpperCase()}|${row.marketId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(row as SymbolSuggestion);
    }
    return merged;
  }, [query, remote]);
  const popular = useMemo(() => popularSymbols(), []);
  const rows: SymbolSuggestion[] = query.trim() ? suggestions : popular;
  const rawSymbol = query.trim().toUpperCase();
  const rawMarket = binanceSymbol(rawSymbol) ? 'CRYPTO' : marketHint;

  useEffect(() => { setQuery(value); setTouched(false); setOpen(false); }, [value]);

  useEffect(() => {
    if (touched) { setOpen(true); setHighlight(0); }
  }, [rows.length, touched]);

  useEffect(() => {
    if (inline) return;
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [inline]);

  const choose = (s: SymbolSuggestion) => {
    onPick(s.symbol, s.marketId);
    setQuery(s.symbol);
    setTouched(false);
    setOpen(false);
  };

  const chartTyped = () => {
    if (!rawSymbol) return;
    if (onSubmit) onSubmit(rawSymbol);
    else onPick(rawSymbol, rawMarket);
    setTouched(false);
    setOpen(false);
  };

  const results = open && (
    <div className={cn(
      'z-50 max-h-80 overflow-y-auto p-1 shadow-2xl',
      inline ? 'rounded-xl border border-border/40 glass-card-subtle' : 'absolute left-0 top-full mt-1.5 w-80 rounded-xl border border-border/40 glass-card-strong',
    )}>
      <p className="px-2 pb-1 pt-0.5 text-[8px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/60">
        {query.trim() ? 'Matches' : 'Popular'}
      </p>
      {rows.map((s, i) => (
        <div
          key={`${s.symbol}-${s.marketId}`}
          onMouseEnter={() => setHighlight(i)}
          onMouseDown={(e) => { e.preventDefault(); choose(s); }}
          className={cn(
            'flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 transition-colors',
            i === highlight ? 'bg-primary/15' : 'hover:bg-accent/50',
          )}
        >
          <span className="flex min-w-0 flex-col">
            <span className="font-mono text-[11px] font-bold text-foreground">{s.symbol}</span>
            <span className="truncate text-[9px] text-muted-foreground">{s.name}</span>
          </span>
          <span className="ml-2 flex shrink-0 items-center gap-1.5">
            {s.price != null && s.price > 0 && (
              <span className="font-mono text-[10px] text-muted-foreground">{s.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
            )}
            {showMarket && <span className="rounded bg-accent/40 px-1.5 py-0.5 text-[8px] font-bold uppercase text-muted-foreground">{s.marketId}</span>}
          </span>
        </div>
      ))}
      {rows.length === 0 && !loading && (
        <div className="px-2 py-1.5">
          <p className="text-[10px] text-muted-foreground">No matches for “{query.trim()}”.</p>
          {rawSymbol && (
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); chartTyped(); }}
              className="mt-1 w-full rounded-lg bg-primary/15 px-2 py-1.5 text-left text-[10px] text-foreground hover:bg-primary/25"
            >
              Chart <span className="font-mono font-bold">{rawSymbol}</span>
              <span className="ml-1 text-muted-foreground">on {rawMarket}</span>
            </button>
          )}
        </div>
      )}
      {loading && rows.length === 0 && (
        <p className="px-2 py-1.5 text-[10px] text-muted-foreground">Searching…</p>
      )}
      {query.trim() && rows.length > 0 && (
        <button
          type="button"
          onMouseDown={(e) => { e.preventDefault(); chartTyped(); }}
          className="mt-0.5 w-full rounded-lg px-2 py-1 text-left text-[9px] text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          Chart <span className="font-mono font-bold text-foreground">{rawSymbol}</span> on {rawMarket} ↵
        </button>
      )}
    </div>
  );

  return (
    <div ref={boxRef} className={cn('relative', className)}>
      <div className={cn('flex items-center gap-1 rounded-lg bg-accent/40', compact ? 'px-1.5 py-0.5' : 'px-2 py-1')}>
        <Search size={compact ? 11 : 12} className="shrink-0 text-muted-foreground" />
        <input
          value={query}
          autoFocus={autoFocus}
          onChange={(e) => { setTouched(true); setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(h + 1, Math.max(0, rows.length - 1))); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
            else if (e.key === 'Enter') {
              e.preventDefault();
              if (open && rows[highlight]) choose(rows[highlight]);
              else chartTyped();
              setOpen(false);
            } else if (e.key === 'Escape') { setOpen(false); }
          }}
          placeholder={placeholder}
          spellCheck={false}
          className={cn('bg-transparent font-mono font-bold text-foreground outline-none placeholder:text-muted-foreground/50', compact ? 'w-24 text-[10px]' : 'w-32 text-[11px]')}
        />
        {loading && <span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground/70" />}
      </div>
      {results}
    </div>
  );
}
