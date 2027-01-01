'use client';

// ── Shared metric grid ──────────────────────────────────────────────────────
// One definition of the performance tiles, used by the Backtest bench and the
// Strategy Studio. Eight primary cards (4 × 2 on wide panels, 2 × 4 narrow)
// follow the three-level hierarchy: label › value › context caption. Remaining
// metrics sit behind "All metrics". Missing data is UNAVAILABLE — never faked.

import React from 'react';
import {
  EXTRA_METRIC_CARDS,
  PRIMARY_METRIC_CARDS,
  resolveMetricCard,
  type MetricCardSpec,
  type ResolvedMetricCard,
} from '@/lib/backtest/metric-cards';
import { cn } from '@/lib/utils';

/** The subset of the runtime's metric definition we render. */
export interface MetricDefinitionLike {
  definition?: string;
  method?: string;
}

function hintFor(label: string, definition?: MetricDefinitionLike): string {
  if (!definition?.definition) return label;
  return `${definition.definition}${definition.method ? ` (${definition.method})` : ''}`;
}

export function StatCard({
  card,
  hint,
  compact = false,
}: {
  card: ResolvedMetricCard;
  hint?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        'min-w-0 border border-border/70 glass-card-subtle transition-colors duration-150 hover:border-primary',
        compact ? 'rounded-xl px-3 py-2.5' : 'rounded-2xl px-4 py-3.5',
      )}
      data-metric={card.key}
      title={hint}
    >
      <p
        className={cn(
          'truncate font-medium text-muted-foreground',
          compact ? 'text-[11px]' : 'text-[12px]',
        )}
      >
        {card.label}
      </p>
      <p
        className={cn(
          'mt-1.5 truncate font-mono tabular-nums leading-tight',
          card.unavailable
            ? 'text-[13px] font-normal tracking-wide text-muted-foreground'
            : cn(
                compact ? 'text-[17px]' : 'text-[23px]',
                'font-semibold',
                card.tone === 'positive'
                  ? 'text-emerald-400'
                  : card.tone === 'negative'
                    ? 'text-rose-400'
                    : 'text-foreground',
              ),
        )}
      >
        {card.valueText}
      </p>
      {card.sub ? (
        <p
          className={cn(
            'truncate text-muted-foreground/80',
            compact ? 'mt-1 text-[10px]' : 'mt-1.5 text-[11px]',
          )}
        >
          {card.sub}
        </p>
      ) : null}
    </div>
  );
}

export function MetricGrid({
  metrics,
  definitions,
  initialCapital,
}: {
  metrics: Record<string, number | null | undefined>;
  definitions?: Record<string, MetricDefinitionLike>;
  initialCapital?: number | null;
}) {
  const renderCard = (spec: MetricCardSpec, compact: boolean) => {
    const card = resolveMetricCard(spec, metrics, initialCapital);
    return (
      <StatCard
        key={spec.key}
        card={card}
        compact={compact}
        hint={hintFor(card.label, definitions?.[spec.key])}
      />
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {PRIMARY_METRIC_CARDS.map((spec) => renderCard(spec, false))}
      </div>
      {EXTRA_METRIC_CARDS.length > 0 && (
        <details className="text-[11px] text-muted-foreground">
          <summary className="cursor-pointer select-none">All metrics</summary>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {EXTRA_METRIC_CARDS.map((spec) => renderCard(spec, true))}
          </div>
        </details>
      )}
    </div>
  );
}

/** An expandable glossary, so "Calmar 0.7" is never an unexplained number. */
export function MetricDefinitions({ definitions }: { definitions?: Record<string, MetricDefinitionLike> }) {
  const entries = Object.entries(definitions ?? {}).filter(([, value]) => value?.definition);
  if (!entries.length) return null;
  return (
    <details className="mt-2 text-[11px] text-muted-foreground">
      <summary className="cursor-pointer select-none">What do these numbers mean?</summary>
      <dl className="mt-1 grid gap-1 sm:grid-cols-2">
        {entries.map(([name, value]) => (
          <div key={name} className="rounded-lg bg-black/20 px-2 py-1">
            <dt className="font-mono text-[10px] text-foreground">{name}</dt>
            <dd className="leading-relaxed">{value.definition}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
