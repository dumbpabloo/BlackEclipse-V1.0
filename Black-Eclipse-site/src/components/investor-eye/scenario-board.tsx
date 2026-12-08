'use client';

// ── Investor Eye — scenario board ────────────────────────────────────────────
// Six transmission channels scored from OBSERVED events in the current window.
// The word "scenario" here means "what the feed is currently showing through
// this channel", not a simulation of a future. Every card states its matched
// count, its evidence, and the portfolio overlap; a quiet channel says so.

import { useState } from 'react';
import { ChevronDown, ChevronRight, Info } from '@/lib/icons';
import type { Scenario } from '@/lib/investor-eye/exposure';
import { cn } from '@/lib/utils';

interface ScenarioBoardProps {
  scenarios: Scenario[];
  onFocusCountry?: (iso2: string) => void;
}

export function ScenarioBoard({ scenarios, onFocusCountry }: ScenarioBoardProps) {
  const [openId, setOpenId] = useState<string | null>(scenarios[0]?.id ?? null);
  if (scenarios.length === 0) return null;

  return (
    <div className="space-y-1">
      {scenarios.map((scenario) => {
        const open = openId === scenario.id;
        const statusColor = scenario.status === 'observed'
          ? (scenario.intensity >= 0.66 ? '#ef4444' : scenario.intensity >= 0.33 ? '#f59e0b' : '#38bdf8')
          : scenario.status === 'quiet' ? '#64748b' : '#52525b';
        return (
          <div key={scenario.id} className="overflow-hidden rounded-xl border border-white/[0.06] bg-white/[0.015]">
            <button
              type="button"
              onClick={() => setOpenId(open ? null : scenario.id)}
              aria-expanded={open}
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left cursor-pointer hover:bg-white/[0.02]"
            >
              {open ? <ChevronDown size={10} className="shrink-0 text-muted-foreground" /> : <ChevronRight size={10} className="shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-semibold text-foreground/90">{scenario.label}</span>
                  <span className="shrink-0 font-mono text-[10px]" style={{ color: statusColor }}>
                    {scenario.status === 'observed'
                      ? `${Math.round(scenario.intensity * 100)} intensity`
                      : scenario.status}
                  </span>
                </span>
                <span className="mt-1 flex items-center gap-1.5">
                  <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                    <span
                      className="block h-full rounded-full transition-[color,background-color,border-color,opacity,transform]"
                      style={{ width: `${Math.max(2, scenario.intensity * 100)}%`, backgroundColor: statusColor }}
                    />
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground/70">
                    {scenario.matchedCount} ev
                  </span>
                </span>
              </span>
            </button>

            {open && (
              <div className="border-t border-white/[0.05] px-2.5 pb-2 pt-1.5">
                <p className="text-[10px] leading-relaxed text-muted-foreground/75">{scenario.description}</p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {scenario.drivers.map((d) => (
                    <span key={d} className="rounded-sm border border-white/[0.06] bg-white/[0.03] px-1 py-0.5 text-[10px] text-muted-foreground">
                      {d}
                    </span>
                  ))}
                </div>
                {scenario.affected.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {scenario.affected.slice(0, 6).map((row) => (
                      <button
                        key={row.iso2}
                        type="button"
                        onClick={() => onFocusCountry?.(row.iso2)}
                        className={cn(
                          'rounded-sm border px-1 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                          row.portfolioWeight > 0
                            ? 'border-primary/30 bg-primary/[0.06] text-primary hover:bg-primary/15'
                            : 'border-border/30 text-muted-foreground hover:border-primary/40 hover:text-foreground',
                        )}
                        title={`${row.name} · ${row.eventCount} events${row.portfolioWeight > 0 ? ` · ${(row.portfolioWeight * 100).toFixed(1)}% of portfolio` : ''}`}
                      >
                        {row.iso2} {row.eventCount}
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-1.5 flex items-start gap-1 text-[10px] leading-relaxed text-muted-foreground/55">
                  <Info size={9} className="mt-0.5 shrink-0" />
                  <span>{scenario.caveat}</span>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
