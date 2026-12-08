"use client";

// The archive drew DGM's most persuasive picture: a tree where colour is the
// measured score, the bright path is the winner's ancestry, and a dip is visible
// as a step backwards that still led somewhere. This renders the states the
// control panel already fetched. It is read-only and never invents a score:
// an unmeasured state gets a hollow, muted point.

import { useMemo } from "react";
import type { EvolutionHarnessState } from "@/lib/harness/clients/evolution-client";
import { buildLineageLayout } from "@/lib/harness/rsl-lineage";
import { useT } from "@/lib/i18n/use-t";

const POINT_RADIUS = 5;

function pointClass(utility: number | null): string {
  if (utility === null) return "fill-slate-600/60 stroke-slate-500/60";
  if (utility >= 0.5) return "fill-emerald-400/80 stroke-emerald-300";
  if (utility >= 0.25) return "fill-sky-400/70 stroke-sky-300";
  return "fill-amber-400/70 stroke-amber-300";
}

export function RslLineageTree({
  states,
  className = "",
}: {
  states: readonly EvolutionHarnessState[];
  className?: string;
}) {
  const t = useT();
  const layout = useMemo(
    () =>
      buildLineageLayout(
        states.map((state) => ({
          id: state.id,
          parentStateId: state.parentStateId,
          status: state.status,
          utility: state.utility,
        })),
      ),
    [states],
  );

  return (
    <div className={`rounded-xl border border-border/30 bg-background/20 p-2.5 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h5 className="text-xs font-semibold text-foreground">{t("evolution.lineage.title")}</h5>
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            {t("evolution.lineage.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/80" />
            {t("evolution.lineage.legendStrong")}
          </span>
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-sky-400/70" />
            {t("evolution.lineage.legendMid")}
          </span>
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full border border-slate-500/60" />
            {t("evolution.lineage.legendUnmeasured")}
          </span>
        </div>
      </div>

      {states.length === 0 ? (
        <p className="mt-2 text-[10px] text-muted-foreground">{t("evolution.lineage.empty")}</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <svg
            width={Math.max(layout.width, 320)}
            height={Math.max(layout.height, 60)}
            role="img"
            aria-label={t("evolution.lineage.title")}
            className="min-w-full"
          >
            {layout.edges.map((edge) => {
              const from = layout.points.find((point) => point.id === edge.from);
              const to = layout.points.find((point) => point.id === edge.to);
              if (!from || !to) return null;
              const onPath =
                from.onBestPath &&
                to.onBestPath &&
                layout.bestPath.includes(from.id) &&
                layout.bestPath.includes(to.id);
              return (
                <line
                  key={`${edge.from}->${edge.to}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  className={onPath ? "stroke-emerald-400/30" : "stroke-border/40"}
                  strokeWidth={onPath ? 1.6 : 1}
                />
              );
            })}
            {layout.points.map((point) => (
              <g key={point.id}>
                {point.dip && (
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r={POINT_RADIUS + 3}
                    className="fill-none stroke-amber-400/50"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                )}
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={point.isBest ? POINT_RADIUS + 1.5 : POINT_RADIUS}
                  className={pointClass(point.utility)}
                  strokeWidth={point.isBest ? 2 : 1}
                  fillOpacity={point.utility === null ? 0 : undefined}
                />
                <title>
                  {[
                    point.id,
                    point.utility === null
                      ? t("evolution.lineage.unmeasured")
                      : t("evolution.lineage.utility", { value: point.utility.toFixed(3) }),
                    point.isBest ? t("evolution.lineage.best") : "",
                    point.dip ? t("evolution.lineage.dip") : "",
                    point.status,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </title>
              </g>
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}
