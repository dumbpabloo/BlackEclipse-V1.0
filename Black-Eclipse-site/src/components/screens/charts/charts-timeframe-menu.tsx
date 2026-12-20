'use client';

// ── Charts timeframe selector ────────────────────────────────────────────────
// Pinned favorite timeframes sit inline in the single-row header so they never
// wrap; all 18 timeframes live inside a portal-based ToolbarMenu grouped by
// unit (Seconds, Minutes, Hours, Days+).

import React, { useEffect, useState } from 'react';
import { Star } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { ToolbarMenu } from '@/components/chart/toolbar-menu';
import type { Timeframe } from '@/lib/chart/types';

export const HEADER_TIMEFRAMES: Timeframe[] = [
  '1s', '5s', '10s', '15s', '30s',
  '1m', '2m', '3m', '5m', '10m', '15m', '30m',
  '1H', '2H', '4H',
  '1D', '1W', '1M',
];

const DEFAULT_PINNED: Timeframe[] = ['1m', '5m', '15m', '1H', '4H', '1D'];
const PINNED_STORAGE_KEY = 'be_charts_pinned_tfs_v1';

const TIMEFRAME_GROUPS: Array<{ label: string; items: Timeframe[] }> = [
  { label: 'Seconds', items: ['1s', '5s', '10s', '15s', '30s'] },
  { label: 'Minutes', items: ['1m', '2m', '3m', '5m', '10m', '15m', '30m'] },
  { label: 'Hours', items: ['1H', '2H', '4H'] },
  { label: 'Days+', items: ['1D', '1W', '1M'] },
];

function readPinned(): Timeframe[] {
  if (typeof window === 'undefined') return DEFAULT_PINNED;
  try {
    const raw = window.localStorage.getItem(PINNED_STORAGE_KEY);
    if (!raw) return DEFAULT_PINNED;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PINNED;
    const valid = parsed.filter((tf): tf is Timeframe => HEADER_TIMEFRAMES.includes(tf));
    return valid.length > 0 ? valid : DEFAULT_PINNED;
  } catch {
    return DEFAULT_PINNED;
  }
}

export interface ChartsTimeframeMenuProps {
  value: Timeframe;
  onChange: (timeframe: Timeframe) => void;
}

export function ChartsTimeframeMenu({ value, onChange }: ChartsTimeframeMenuProps) {
  const [pinned, setPinned] = useState<Timeframe[]>(DEFAULT_PINNED);

  useEffect(() => {
    setPinned(readPinned());
  }, []);

  const togglePin = (tf: Timeframe) => {
    setPinned((prev) => {
      const has = prev.includes(tf);
      const next = has ? prev.filter((item) => item !== tf) : [...prev, tf];
      if (next.length === 0) return prev;
      next.sort((a, b) => HEADER_TIMEFRAMES.indexOf(a) - HEADER_TIMEFRAMES.indexOf(b));
      try { window.localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  // Always show the active timeframe inline even if it is not pinned.
  const inline = pinned.includes(value) ? pinned : [...pinned, value].sort(
    (a, b) => HEADER_TIMEFRAMES.indexOf(a) - HEADER_TIMEFRAMES.indexOf(b),
  );

  return (
    <div
      className="flex h-7 shrink-0 items-center gap-0.5 rounded-lg bg-white/[0.03] px-0.5"
      role="group"
      aria-label="Timeframe"
    >
      {inline.map((tf) => (
        <button
          key={tf}
          type="button"
          onClick={() => onChange(tf)}
          aria-pressed={value === tf}
          className={cn(
            'flex h-6 shrink-0 items-center rounded-md px-1.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer',
            value === tf
              ? 'bg-white/12 text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {tf}
        </button>
      ))}
      <ToolbarMenu
        label=""
        title="All timeframes"
        width={220}
        triggerClassName="h-6 px-1 bg-transparent hover:bg-white/10"
      >
        {(close) => (
          <div className="space-y-2 p-0.5">
            {TIMEFRAME_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="mb-1 px-1.5 text-[10px] font-semibold text-muted-foreground/60">
                  {group.label}
                </p>
                <div className="grid grid-cols-3 gap-1">
                  {group.items.map((tf) => {
                    const isPinned = pinned.includes(tf);
                    const active = value === tf;
                    return (
                      <div
                        key={tf}
                        className={cn(
                          'flex items-center justify-between rounded-md border px-1.5 py-1 transition-colors',
                          active
                            ? 'border-white/20 bg-white/10 text-foreground'
                            : 'border-white/5 bg-white/[0.02] text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => { onChange(tf); close(); }}
                          className="flex-1 text-left font-mono text-[10px] font-semibold cursor-pointer"
                        >
                          {tf}
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePin(tf)}
                          aria-label={isPinned ? `Unpin ${tf}` : `Pin ${tf}`}
                          title={isPinned ? `Unpin ${tf}` : `Pin ${tf} to header`}
                          className={cn(
                            'ml-0.5 rounded p-0.5 transition-colors cursor-pointer',
                            isPinned ? 'text-amber-400' : 'text-muted-foreground/35 hover:text-muted-foreground',
                          )}
                        >
                          <Star size={9} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </ToolbarMenu>
    </div>
  );
}
