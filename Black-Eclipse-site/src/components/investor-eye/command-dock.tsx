'use client';

// ── Investor Eye — command dock ──────────────────────────────────────────────
// The bottom console strip. It replaces the old card timeline with one compact
// surface that answers three questions at a glance:
//
//   WINDOW   what period am I reading, and where is activity concentrated?
//   SCOPE    which country/radius is the current analysis limited to?
//   ACTION   open the command palette, change projection, toggle the heat layer.
//
// The histogram is built from the same events the map draws, so it cannot drift
// from the pins. A quiet window renders a flat rail, not invented bars.

import { useMemo } from 'react';
import { Command, Flame, Globe2, Layers2, Target, X } from '@/lib/icons';
import { severityWeight } from '@/lib/investor-eye/classify';
import { SEVERITY_COLORS, SEVERITY_ORDER } from '@/lib/investor-eye/layers';
import {
  TIME_RANGES, type MapMode, type TimeRangeId,
} from '@/lib/investor-eye/store';
import type { NormalizedEvent } from '@/lib/investor-eye/types';
import { cn } from '@/lib/utils';

interface CommandDockProps {
  timeRange: TimeRangeId;
  onTimeRange: (id: TimeRangeId) => void;
  events: NormalizedEvent[];
  windowHours: number;
  targetIso: string | null;
  targetName: string | null;
  radiusKm: number;
  onRadius: (km: number) => void;
  scopedCount: number;
  onCommand: () => void;
  heatOn: boolean;
  onToggleHeat: () => void;
  mapMode: MapMode;
  onMapMode: (mode: MapMode) => void;
}

const BUCKETS = 44;

export function CommandDock({
  timeRange, onTimeRange, events, windowHours,
  targetIso, targetName, radiusKm, onRadius, scopedCount,
  onCommand, heatOn, onToggleHeat, mapMode, onMapMode,
}: CommandDockProps) {
  const histogram = useMemo(() => {
    const now = Date.now();
    const start = now - windowHours * 36e5;
    const span = Math.max(1, now - start);
    const bars = Array.from({ length: BUCKETS }, () => ({
      weight: 0,
      severity: 'low' as NormalizedEvent['severity'],
    }));
    for (const event of events) {
      const t = Date.parse(event.publishedAt);
      if (!Number.isFinite(t)) continue;
      const pct = (t - start) / span;
      if (pct < 0 || pct > 1) continue;
      const index = Math.min(BUCKETS - 1, Math.floor(pct * BUCKETS));
      bars[index].weight += severityWeight(event.severity);
      const rank = SEVERITY_ORDER.indexOf(event.severity);
      if (rank > SEVERITY_ORDER.indexOf(bars[index].severity)) {
        bars[index].severity = event.severity;
      }
    }
    const max = Math.max(1, ...bars.map((b) => b.weight));
    return bars.map((b) => ({ ...b, height: b.weight > 0 ? Math.max(2, (b.weight / max) * 28) : 1 }));
  }, [events, windowHours]);

  return (
    <div className="pointer-events-auto w-full max-w-[1180px] overflow-hidden rounded-xl border border-white/10 bg-[#05080a]/84 shadow-[0_18px_60px_rgba(0,0,0,0.7)] backdrop-blur-2xl">
      <div className="grid grid-cols-1 divide-y divide-white/[0.07] md:grid-cols-[1.35fr_1fr_auto] md:divide-x md:divide-y-0">
        {/* WINDOW */}
        <section className="px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[8px] font-bold uppercase tracking-[0.2em] text-primary/80">Window</span>
            <span className="font-mono text-[8px] text-muted-foreground/60">
              {events.length} EVENTS · {windowHours}H
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1">
            {TIME_RANGES.map((range) => (
              <button
                key={range.id}
                type="button"
                onClick={() => onTimeRange(range.id as TimeRangeId)}
                aria-pressed={timeRange === range.id}
                className={cn(
                  'rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold transition-colors cursor-pointer',
                  timeRange === range.id
                    ? 'border-primary/45 bg-primary/15 text-primary'
                    : 'border-transparent text-muted-foreground/70 hover:border-white/10 hover:text-foreground',
                )}
              >
                {range.label}
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex items-end gap-[2px]">
            {histogram.map((bar, index) => (
              <span
                key={index}
                className="flex-1 rounded-[1px]"
                style={{
                  height: `${bar.height}px`,
                  backgroundColor: bar.weight > 0 ? SEVERITY_COLORS[bar.severity] : 'rgba(255,255,255,0.07)',
                  opacity: bar.weight > 0 ? 0.9 : 1,
                }}
                title={`${index < BUCKETS - 1 ? `${Math.round((index / BUCKETS) * windowHours)}h–${Math.round(((index + 1) / BUCKETS) * windowHours)}h` : 'now'} in window`}
              />
            ))}
          </div>
          <div className="mt-0.5 flex justify-between font-mono text-[7px] text-muted-foreground/40">
            <span>-{windowHours}H</span>
            <span>NOW</span>
          </div>
        </section>

        {/* SCOPE */}
        <section className="px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 font-mono text-[8px] font-bold uppercase tracking-[0.2em] text-primary/80">
              <Target size={9} /> Scope
            </span>
            {targetIso ? (
              <button
                type="button"
                onClick={() => onRadius(0)}
                className="flex items-center gap-0.5 font-mono text-[7px] text-muted-foreground/60 hover:text-foreground cursor-pointer"
                aria-label="Clear focus radius"
              >
                <X size={8} /> OFF
              </button>
            ) : null}
          </div>
          {targetIso ? (
            <>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="font-mono text-[13px] font-bold text-primary">{targetIso}</span>
                <span className="min-w-0 truncate text-[9px] text-muted-foreground">{targetName}</span>
                <span className="ml-auto shrink-0 font-mono text-[8px] text-muted-foreground/60">
                  {radiusKm > 0 ? `${scopedCount} in ${radiusKm}km` : 'radius off'}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {[0, 250, 500, 1000, 2000].map((km) => (
                  <button
                    key={km}
                    type="button"
                    onClick={() => onRadius(km)}
                    className={cn(
                      'rounded border px-1.5 py-0.5 font-mono text-[8px] transition-colors cursor-pointer',
                      radiusKm === km
                        ? 'border-primary/45 bg-primary/15 text-primary'
                        : 'border-white/10 text-muted-foreground/70 hover:border-primary/30 hover:text-foreground',
                    )}
                  >
                    {km === 0 ? 'OFF' : `${km}KM`}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="mt-1">
              <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground/55">
                No target selected
              </div>
              <div className="mt-0.5 text-[8px] text-muted-foreground/40">
                Click a country to scope events, exposure and signals.
              </div>
            </div>
          )}
        </section>

        {/* ACTION */}
        <section className="flex items-center gap-1.5 px-3 py-2">
          <button
            type="button"
            onClick={onCommand}
            className="flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1.5 font-mono text-[9px] font-bold uppercase tracking-wider text-primary hover:bg-primary/20 cursor-pointer"
            title="Command palette (⌘K)"
          >
            <Command size={12} /> Command
            <kbd className="rounded bg-black/40 px-1 text-[7px] text-primary/70">⌘K</kbd>
          </button>
          <button
            type="button"
            onClick={() => onMapMode(mapMode === '2d' ? 'globe' : '2d')}
            className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 font-mono text-[8px] uppercase tracking-wider text-muted-foreground hover:border-primary/30 hover:text-foreground cursor-pointer"
            title="Switch projection"
          >
            <Globe2 size={11} /> {mapMode === '2d' ? 'Globe' : 'Map'}
          </button>
          <button
            type="button"
            onClick={onToggleHeat}
            aria-pressed={heatOn}
            className={cn(
              'flex items-center gap-1 rounded-lg border px-2 py-1.5 font-mono text-[8px] uppercase tracking-wider cursor-pointer',
              heatOn
                ? 'border-orange-400/40 bg-orange-400/10 text-orange-200'
                : 'border-white/10 text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
            title="Toggle the event heatmap"
          >
            <Flame size={11} /> Heat
          </button>
          <div className="ml-2 hidden xl:flex items-center gap-1.5">
            <Layers2 size={10} className="text-muted-foreground/50" />
            {SEVERITY_ORDER.map((severity) => (
              <span key={severity} className="flex items-center gap-0.5 font-mono text-[7px] uppercase text-muted-foreground/55">
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: SEVERITY_COLORS[severity] }} />
                {severity[0]}
              </span>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
