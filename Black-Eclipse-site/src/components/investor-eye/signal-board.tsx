'use client';

// ── Investor Eye — signal board ──────────────────────────────────────────────
// The decision-first list: the handful of observed events that deserve a look
// first, each with the reasons it ranked where it did. It is intentionally not
// a headline feed — the feed lives in the Selection pane — and it never says
// "buy" or "sell". Every row explains its own order.

import { useMemo, useState } from 'react';
import { ArrowUpRight, MapPin, ShieldAlert } from '@/lib/icons';
import { SEVERITY_COLORS } from '@/lib/investor-eye/layers';
import { relativeAge } from '@/lib/investor-eye/format';
import type { Signal } from '@/lib/investor-eye/exposure';
import { cn } from '@/lib/utils';

type SignalFilter = 'all' | 'portfolio' | 'high';

interface SignalBoardProps {
  signals: Signal[];
  onSelect: (signal: Signal) => void;
  onFocusCountry?: (iso2: string) => void;
}

export function SignalBoard({ signals, onSelect, onFocusCountry }: SignalBoardProps) {
  const [filter, setFilter] = useState<SignalFilter>('all');

  const portfolioCount = useMemo(
    () => signals.filter((s) => s.affected.some((a) => a.portfolioWeight > 0)).length,
    [signals],
  );
  const highCount = useMemo(
    () => signals.filter((s) => s.event.severity === 'high' || s.event.severity === 'critical').length,
    [signals],
  );
  const visible = useMemo(() => {
    if (filter === 'portfolio') return signals.filter((s) => s.affected.some((a) => a.portfolioWeight > 0));
    if (filter === 'high') return signals.filter((s) => s.event.severity === 'high' || s.event.severity === 'critical');
    return signals;
  }, [signals, filter]);

  if (signals.length === 0) {
    return (
      <div className="rounded-xl border border-border/20 px-3 py-4 text-center text-[10px] text-muted-foreground/70">
        No events in this window. The map is honest about an empty feed — it does
        not invent signals.
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1">
        {([
          ['all', `All (${signals.length})`],
          ['portfolio', `Portfolio (${portfolioCount})`],
          ['high', `High+ (${highCount})`],
        ] as Array<[SignalFilter, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            aria-pressed={filter === id}
            className={cn(
              'rounded-lg border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
              filter === id
                ? 'border-primary/40 bg-primary/15 text-primary'
                : 'border-white/[0.06] bg-white/[0.02] text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {visible.length === 0 ? (
        <div className="rounded-xl border border-border/20 px-3 py-3 text-center text-[10px] text-muted-foreground/70">
          No signals match this filter.
        </div>
      ) : (
        <div className="space-y-1">
          {visible.map((signal, index) => {
        const { event } = signal;
        const color = SEVERITY_COLORS[event.severity];
        return (
          <button
            key={event.id ?? event.dedupKey ?? index}
            type="button"
            onClick={() => onSelect(signal)}
            className="group flex w-full items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.015] px-2 py-2 text-left transition-colors hover:border-primary/30 hover:bg-primary/[0.04] cursor-pointer"
          >
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono text-[10px] font-medium"
              style={{ borderColor: `${color}66`, color, backgroundColor: `${color}14` }}
            >
              {index + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-start justify-between gap-1">
                <span className="line-clamp-2 text-[10.5px] font-medium leading-snug text-foreground/95">
                  {event.headline || event.title}
                </span>
                <span className="shrink-0 font-mono text-[10px]" style={{ color }}>
                  {event.severity}
                </span>
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-1">
                {signal.reasons.map((reason) => (
                  <span
                    key={reason}
                    className="rounded-sm border border-white/[0.06] bg-white/[0.03] px-1 py-0.5 text-[10px] text-muted-foreground"
                  >
                    {reason}
                  </span>
                ))}
              </span>
              <span className="mt-1 flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground/60">
                  <ShieldAlert size={9} />
                  <span className="truncate">{event.eventType.replace(/_/g, ' ')}</span>
                  <span>·</span>
                  <span className="shrink-0">{relativeAge(event.publishedAt)}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {signal.affected.slice(0, 2).map((a) => (
                    <span
                      key={a.iso2}
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusCountry?.(a.iso2);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          onFocusCountry?.(a.iso2);
                        }
                      }}
                      className={cn(
                        'flex items-center gap-0.5 rounded-sm border border-border/30 px-1 py-0.5 font-mono text-[10px] text-muted-foreground hover:border-primary/40 hover:text-foreground cursor-pointer',
                        a.portfolioWeight > 0 && 'border-primary/30 text-primary',
                      )}
                      title={`${a.name}${a.portfolioWeight > 0 ? ` · ${(a.portfolioWeight * 100).toFixed(1)}% of portfolio` : ''}`}
                    >
                      <MapPin size={8} />
                      {a.iso2}
                    </span>
                  ))}
                  <ArrowUpRight size={10} className="text-muted-foreground/40 group-hover:text-primary" />
                </span>
              </span>
            </span>
          </button>
        );
      })}
        </div>
      )}
    </div>
  );
}
