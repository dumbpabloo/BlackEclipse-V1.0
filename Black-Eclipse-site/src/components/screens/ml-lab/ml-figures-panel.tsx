'use client';

// ── The ML figure gallery ────────────────────────────────────────────────────
//
// A trained run is not just a table: the reader wants to SEE the fit. This
// panel asks the runtime for the computed figures of a stored run (its own
// out-of-fold predictions, fold metrics and importance) and renders them with
// the SAME chart surface the chat uses. Nothing is drawn in the browser: the
// Python engine builds a validated ChartSpec and the chart surface draws it.
//
// An unavailable figure is never hidden and never empty: its reason is shown,
// because "there was not enough holdout to measure importance" is a finding.

import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from '@/lib/icons';
import { mlClient, type MlFigureRecord, type MlFiguresResult } from '@/lib/ml-client';
import { ResponseChart } from '@/components/response/response-chart';
import type { ChartBlock } from '@/lib/response/contract';
import { cn } from '@/lib/utils';

/**
 * A computed figure → the chart block the response surface already draws.
 *
 * The spec is validated by the engine; the block is only a transport shape, so
 * every mark, axis label and the computed source survive unchanged.
 */
function blockFor(figure: MlFigureRecord): ChartBlock | null {
  const spec = figure.spec;
  if (!spec || !spec.panels?.length) return null;
  return {
    type: 'chart',
    chartType: 'auto',
    title: figure.title,
    source: spec.source,
    series: [],
    // The engine validated this spec already. The block's inferred type is
    // narrower about label values on `y`, while the engine (and the scene
    // contract it validates) accepts category labels there — so this is a
    // transport cast, not a data change.
    panels: spec.panels as unknown as ChartBlock['panels'],
    legend: true,
    zoom: false,
    smooth: false,
    stacked: false,
  };
}

export function MlFiguresPanel({
  runId,
  className,
  height = 300,
}: {
  runId: string;
  className?: string;
  height?: number;
}) {
  const [data, setData] = useState<MlFiguresResult | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setSelected(null);
    mlClient
      .getRunFigures(runId)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setSelected(result.figures.find((figure) => figure.available)?.name ?? null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'The figures could not be built');
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const active = useMemo(
    () => data?.figures.find((figure) => figure.name === selected) ?? null,
    [data, selected],
  );
  const block = active ? blockFor(active) : null;

  return (
    <div className={cn('glass-card rounded-xl p-3', className)}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-foreground">Model figures</p>
          <p className="text-[10px] text-muted-foreground">
            Out-of-sample, computed from this run — not a forecast.
          </p>
        </div>
        {data?.task && (
          <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-muted-foreground">
            {data.task}
          </span>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-amber-400/30 bg-amber-400/5 px-2 py-1.5 text-[11px] text-amber-200/90">
          {error}
        </p>
      )}

      {!data && !error && (
        <div className="flex h-24 items-center justify-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 size={13} className="animate-spin" />
          Building the figures…
        </div>
      )}

      {data && (
        <>
          <div className="mb-2 flex flex-wrap gap-1">
            {data.figures.map((figure) => (
              <button
                key={figure.name}
                type="button"
                onClick={() => setSelected(figure.name)}
                title={figure.available ? figure.title : figure.reason}
                className={cn(
                  'rounded-md px-2 py-1 text-[10px] transition-colors',
                  figure.name === selected
                    ? 'bg-white/10 text-foreground'
                    : 'text-muted-foreground hover:bg-white/5 hover:text-foreground',
                  !figure.available && 'opacity-50',
                )}
              >
                {figure.title}
              </button>
            ))}
          </div>

          {active && !active.available && (
            <p className="rounded-md border border-white/10 px-2 py-2 text-[11px] text-muted-foreground">
              {active.reason || 'This figure cannot be computed from the stored run.'}
            </p>
          )}

          {active && active.available && block && (
            <ResponseChart block={block} height={height} focusable />
          )}

          {active && active.available && !block && (
            <p className="rounded-md border border-white/10 px-2 py-2 text-[11px] text-muted-foreground">
              The figure was computed but carries no panels to draw.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export default MlFiguresPanel;
