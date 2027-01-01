'use client';

import { cn } from '@/lib/utils';
import {
  HISTORY_RANGES, HISTORY_RANGE_LABELS, type HistoryRange,
} from '@/hooks/use-price-histories';

/** Compact frosted segmented lookback selector (1M ... 2Y). */
export function RangePicker({
  value,
  onChange,
  label = 'Lookback window',
}: {
  value: HistoryRange;
  onChange: (next: HistoryRange) => void;
  label?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-0.5 rounded-xl border border-border/40 bg-background/40 p-0.5"
    >
      {HISTORY_RANGES.map((range) => (
        <button
          key={range}
          type="button"
          onClick={() => onChange(range)}
          aria-pressed={value === range}
          title={`Use ${HISTORY_RANGE_LABELS[range]} price history`}
          className={cn(
            'rounded-lg px-2 py-1 font-mono text-[10px] font-medium transition-[color,background-color,border-color,opacity,transform] cursor-pointer',
            value === range
              ? 'bg-primary/15 text-primary border border-primary/30'
              : 'border border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/40',
          )}
        >
          {HISTORY_RANGE_LABELS[range]}
        </button>
      ))}
    </div>
  );
}
