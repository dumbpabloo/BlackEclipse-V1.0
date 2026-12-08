'use client';

// ── Investor Eye — country exposure table ────────────────────────────────────
// The "where am I exposed?" answer. One row per country that has events, a
// market print or a portfolio weight. Sort by the composite, observed event
// pressure, portfolio weight or market move; filter by country/region/channel.
//
// The composite is descriptive and its inputs are visible on the row. It is not
// a price target, probability or recommendation.

import { useMemo, useState } from 'react';
import { ArrowUpDown, Filter, MapPin, Search } from '@/lib/icons';
import type { CountryExposure } from '@/lib/investor-eye/exposure';
import { formatPct } from '@/lib/investor-eye/format';
import { cn } from '@/lib/utils';

type SortKey = 'exposure' | 'events' | 'portfolio' | 'market' | 'severity';

const SORTS: Array<{ id: SortKey; label: string }> = [
  { id: 'exposure', label: 'Composite' },
  { id: 'events', label: 'Events' },
  { id: 'severity', label: 'Severity' },
  { id: 'portfolio', label: 'Portfolio' },
  { id: 'market', label: 'Move' },
];

interface ExposureTableProps {
  rows: CountryExposure[];
  selectedIso?: string | null;
  onSelect: (iso2: string) => void;
  /** Number of countries with a non-zero portfolio weight. */
  portfolioCountries?: number;
}

export function ExposureTable({ rows, selectedIso, onSelect, portfolioCountries = 0 }: ExposureTableProps) {
  const [sort, setSort] = useState<SortKey>('exposure');
  const [desc, setDesc] = useState(true);
  const [query, setQuery] = useState('');

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) => r.name.toLowerCase().includes(q)
        || r.iso2.toLowerCase().includes(q)
        || r.region.toLowerCase().includes(q)
        || r.topChannels.some((c) => c.channel.toLowerCase().includes(q)))
      : rows;
    const value = (r: CountryExposure): number => {
      switch (sort) {
        case 'events': return r.eventCount;
        case 'severity': return r.severityScore;
        case 'portfolio': return r.portfolioWeight;
        case 'market': return Math.abs(r.marketChangePct ?? 0);
        default: return r.exposureScore;
      }
    };
    return [...filtered].sort((a, b) => (desc ? value(b) - value(a) : value(a) - value(b)));
  }, [rows, sort, desc, query]);

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search size={10} className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Country, region or channel…"
            className="w-full rounded-lg border border-border/40 bg-background/60 py-1.5 pl-6 pr-2 text-[10px] text-foreground outline-none placeholder:text-muted-foreground/50 focus:border-primary/40"
          />
        </div>
        <button
          type="button"
          onClick={() => setDesc((v) => !v)}
          title={desc ? 'Highest first' : 'Lowest first'}
          className="rounded-lg border border-border/30 p-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
          aria-label="Reverse sort order"
        >
          <ArrowUpDown size={11} className={cn(desc ? '' : 'rotate-180')} />
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <Filter size={9} className="text-muted-foreground/60" />
        {SORTS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => { setSort(s.id); setDesc(true); }}
            className={cn(
              'rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer',
              sort === s.id
                ? 'border-primary/35 bg-primary/15 text-primary'
                : 'border-transparent text-muted-foreground hover:bg-accent/40 hover:text-foreground',
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="mt-1.5 flex items-center justify-between px-1 font-mono text-[10px] text-muted-foreground/50">
        <span>{visible.length} countries</span>
        <span>{portfolioCountries > 0 ? `${portfolioCountries} in portfolio` : 'portfolio not loaded'}</span>
      </div>

      <div className="mt-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5 scrollbar-hide">
        {visible.length === 0 && (
          <div className="px-2 py-5 text-center text-[10px] italic text-muted-foreground/70">
            No country matches this filter in the current window.
          </div>
        )}
        {visible.map((row) => {
          const selected = selectedIso === row.iso2;
          const tone = row.exposureScore >= 0.66 ? '#ef4444' : row.exposureScore >= 0.33 ? '#f59e0b' : '#38bdf8';
          return (
            <button
              key={row.iso2}
              type="button"
              onClick={() => onSelect(row.iso2)}
              aria-pressed={selected}
              className={cn(
                'grid w-full grid-cols-[minmax(0,1.25fr)_44px_44px_52px] items-center gap-1 rounded-lg border px-1.5 py-1 text-left transition-colors cursor-pointer',
                selected
                  ? 'border-primary/40 bg-primary/[0.06]'
                  : 'border-transparent hover:border-white/10 hover:bg-white/[0.03]',
              )}
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1">
                  <span className="truncate text-[10px] font-medium text-foreground/95">{row.name}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground/60">{row.iso2}</span>
                  {row.portfolioWeight > 0 && <span className="h-1 w-1 shrink-0 rounded-full bg-primary" title="In portfolio" />}
                </span>
                <span className="mt-0.5 block h-1 overflow-hidden rounded-full bg-white/[0.05]">
                  <span className="block h-full rounded-full" style={{ width: `${Math.max(2, row.exposureScore * 100)}%`, backgroundColor: tone }} />
                </span>
              </span>
              <span className="text-right font-mono text-[10px] text-foreground/85" title="Events in window">
                {row.eventCount}
              </span>
              <span
                className={cn(
                  'text-right font-mono text-[10px]',
                  row.marketChangePct == null
                    ? 'text-muted-foreground/40'
                    : row.marketChangePct >= 0 ? 'text-emerald-400' : 'text-red-400',
                )}
                title={row.marketSymbol ? `${row.marketSymbol} observed change` : 'No market observation'}
              >
                {row.marketChangePct == null ? '—' : formatPct(row.marketChangePct)}
              </span>
              <span className="text-right font-mono text-[10px] text-muted-foreground" title="Portfolio weight">
                {row.portfolioWeight > 0 ? `${(row.portfolioWeight * 100).toFixed(1)}%` : '—'}
              </span>
            </button>
          );
        })}
      </div>

      {rows.length > 0 && (
        <div className="mt-1.5 flex items-start gap-1 border-t border-white/[0.06] pt-1.5 text-[10px] leading-relaxed text-muted-foreground/50">
          <MapPin size={9} className="mt-0.5 shrink-0" />
          <span>
            Composite = observed severity 50% · event breadth 20% · your concentration 20% ·
            observed market move 10%. Descriptive only.
          </span>
        </div>
      )}
    </div>
  );
}
