'use client';

// ── ConvictionCard ───────────────────────────────────────────────────────────
// Compact frosted-glass Stance + Conviction Meter badge rendered inline on a
// bot or group message when the model emits a `[STANCE: ...]` footer.

import { cn } from '@/lib/utils';
import type { StanceMeta } from '@/lib/bots/personality';

const STANCE_STYLES: Record<string, string> = {
  BULLISH: 'border-emerald-400/35 bg-emerald-400/12 text-emerald-200',
  IN: 'border-emerald-400/35 bg-emerald-400/12 text-emerald-200',
  BEARISH: 'border-rose-400/35 bg-rose-400/12 text-rose-200',
  PASS: 'border-rose-400/35 bg-rose-400/12 text-rose-200',
  SKEPTICAL: 'border-amber-400/35 bg-amber-400/12 text-amber-200',
  WATCH: 'border-sky-400/35 bg-sky-400/12 text-sky-200',
  NEUTRAL: 'border-border/40 bg-white/[0.05] text-muted-foreground',
};

const BAR_COLORS: Record<string, string> = {
  BULLISH: 'bg-emerald-400',
  IN: 'bg-emerald-400',
  BEARISH: 'bg-rose-400',
  PASS: 'bg-rose-400',
  SKEPTICAL: 'bg-amber-400',
  WATCH: 'bg-sky-400',
  NEUTRAL: 'bg-muted-foreground',
};

export function StanceBadge({ stance }: { stance: StanceMeta; className?: string }) {
  const key = stance.stance.toUpperCase();
  const style = STANCE_STYLES[key] ?? STANCE_STYLES.NEUTRAL;
  const bar = BAR_COLORS[key] ?? BAR_COLORS.NEUTRAL;
  return (
    <div className={cn('inline-flex items-center gap-2 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide', style)}>
      <span>{key}</span>
      {typeof stance.conviction === 'number' && (
        <span className="inline-flex items-center gap-1.5 font-normal opacity-90">
          <span className="h-1 w-10 overflow-hidden rounded-full bg-white/15">
            <span className={cn('block h-full rounded-full', bar)} style={{ width: `${stance.conviction}%` }} />
          </span>
          <span>{stance.conviction}%</span>
        </span>
      )}
    </div>
  );
}
