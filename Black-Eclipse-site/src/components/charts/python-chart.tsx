'use client';

// ── The chart shell — one surface for every drawn chart ──────────────────────
//
// A chart is drawn by the Python chart engine (matplotlib) in the runtime. This
// shell owns the request, the loading state, the empty state and the honest
// error state; the picture itself is the artifact's bytes, fetched back
// through the artifact route.
//
// What this component keeps:
//   * the background is TRANSPARENT, so the frosted glass card behind it
//     still frosts — the figure is painted to sit on the card, not to replace
//     it;
//   * a failure says what failed. A chart that cannot be drawn is never an
//     empty box;
//   * the picture is labelled "computed" — it is a picture of numbers Eclipse
//     worked out, never a source.
//
// The widgets build a `ChartSpec` (data) and hand it here. There is no option
// object, no callback and no per-widget rendering logic left.

import { useEffect, useMemo, useRef, useState } from "react";
import { chartImageSrc, renderChart, type ChartFigure, type ChartSpec } from "@/lib/harness/charts";
import { useChartPalette } from "@/lib/chart-palette-store";
import { useThemeStore } from "@/lib/theme/store";
import { chartSurface } from "@/lib/chart-surface";
import { generateChartSource } from "@/lib/harness/clients/notebook-client";
import { openChartInNotebook } from "@/lib/chat/notebook-handoff";
import { Code, Loader2 } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface PythonChartProps {
  /** The chart to draw. `null` means "there is nothing to draw" (empty state). */
  spec: ChartSpec | null;
  /** The picture's height in pixels (the width is fluid). */
  height?: number;
  className?: string;
  /** A title above the picture. */
  title?: string;
  /** A short note beside the title (a unit, a window). */
  hint?: string;
  /** What the empty state says. */
  emptyText?: string;
  /** Accessible label for the picture. */
  alt?: string;
  /** Called when the picture is ready. */
  onRendered?: (figure: ChartFigure) => void;
  /** Called when the chart could not be drawn. */
  onError?: (message: string) => void;
}

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; figure: ChartFigure; src: string }
  | { status: "error"; message: string };

export function PythonChart({
  spec,
  height = 240,
  className,
  title,
  hint,
  emptyText = "No data yet",
  alt,
  onRendered,
  onError,
}: PythonChartProps) {
  const [state, setState] = useState<State>({ status: "idle" });
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const requestId = useRef(0);
  const palette = useChartPalette();
  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);
  const surfaceColor = chartSurface(activeTheme).background;

  // The engine draws with the active chart palette (theme-derived or the
  // user's manual override) so the picture matches the rest of the app.
  const themedSpec = useMemo(
    () =>
      spec
        ? {
            ...spec,
            seriesColors: palette.lines.series,
            upColor: palette.candles.up,
            downColor: palette.candles.down,
          }
        : null,
    [spec, palette],
  );

  // The spec is a fresh object on every render in most callers, so the draw
  // is keyed on its CONTENT, not its identity.
  const specKey = useMemo(() => (themedSpec ? JSON.stringify(themedSpec) : ""), [themedSpec]);

  useEffect(() => {
    if (!themedSpec) {
      setState({ status: "idle" });
      return;
    }
    const id = requestId.current + 1;
    requestId.current = id;
    let cancelled = false;
    setState({ status: "loading" });
    renderChart(themedSpec)
      .then((rendered) => {
        if (cancelled || requestId.current !== id) return;
        // A chart whose artifact could not be recorded still has bytes: show
        // them inline. Only a render that produced no picture is an error.
        const src = chartImageSrc(rendered);
        if (!src) {
          const message = "the chart engine returned no picture";
          setState({ status: "error", message });
          onError?.(message);
          return;
        }
        setState({ status: "ready", figure: rendered.figure, src });
        onRendered?.(rendered.figure);
      })
      .catch((err: unknown) => {
        if (cancelled || requestId.current !== id) return;
        const message = err instanceof Error ? err.message : "the chart could not be drawn";
        setState({ status: "error", message });
        onError?.(message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey]);

  const openInNotebook = async () => {
    if (!themedSpec || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      const generated = await generateChartSource(themedSpec);
      openChartInNotebook({
        source: generated.source,
        inputs: { chart: generated.spec ?? themedSpec },
        unsupported: generated.unsupported,
      });
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : "Could not open this chart in the notebook");
    } finally {
      setOpening(false);
    }
  };

  const header = title || hint || spec ? (
    <div className="mb-2 flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        {title && <h3 className="text-sm font-semibold text-foreground truncate">{title}</h3>}
        {hint && <span className="font-mono text-[10px] text-muted-foreground/70">{hint}</span>}
        {openError && <p className="mt-0.5 text-[10px] text-amber-400/80">{openError}</p>}
      </div>
      {spec && (
        <button
          type="button"
          onClick={() => void openInNotebook()}
          disabled={opening}
          aria-label="Open in Notebook"
          title="Open this chart's Python code in the notebook"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border/50 px-2 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          {opening ? <Loader2 size={12} className="animate-spin" /> : <Code size={12} />}
          <span>Open in Notebook</span>
        </button>
      )}
    </div>
  ) : null;

  if (!spec) {
    return (
      <div className={cn("flex flex-col", className)}>
        {header}
        <div className="flex items-center justify-center" style={{ height }}>
          <p className="text-xs text-muted-foreground/70">{emptyText}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col", className)}>
      {header}
      <div className="relative rounded-lg" style={{ height, backgroundColor: surfaceColor }}>
        {state.status === "loading" && (
          <div className="absolute inset-0 z-10 flex items-center justify-center">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
          </div>
        )}
        {state.status === "error" && (
          <div className="absolute inset-0 z-10 flex items-center justify-center px-3 text-center">
            <p className="text-xs text-muted-foreground/70">{state.message}</p>
          </div>
        )}
        {state.status === "ready" && (
          <img
            src={state.src}
            alt={alt ?? state.figure.title ?? state.figure.summary}
            className="h-full w-full object-contain"
            data-testid="python-chart-image"
          />
        )}
      </div>
    </div>
  );
}

export default PythonChart;
