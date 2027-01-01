'use client';

// The computed-figure surface: a Matplotlib / Seaborn / SHAP / ArviZ PNG or SVG
// artifact, or a captured interactive Plotly figure. Always rendered on the
// frosted-glass card (transparent figure background), with a focus-view modal
// and an "Edit code" action wired to the conversation notebook.

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNotebook } from '@/components/chat/notebook-provider';
import type { ComputedFigureBlock } from '@/lib/response/contract';
import { Code, Loader2, Maximize2, Minimize2, X } from '@/lib/icons';
import { PlotlyChart, type PlotlyFigure } from '@/components/charts/plotly-chart';
import { useThemeStore } from '@/lib/theme/store';
import { chartSurface } from '@/lib/chart-surface';
import { cn } from '@/lib/utils';

export interface ComputedFigureViewProps {
  title?: string;
  caption?: string;
  label?: string;
  source?: string;
  plotly?: PlotlyFigure | null;
  imageSrc?: string | null;
  imageAlt?: string;
  code?: string | null;
  onEditCode?: () => void;
  height?: number;
  compact?: boolean;
  unavailableNote?: string;
}

function isPlotly(value: unknown): value is PlotlyFigure {
  return (
    !!value &&
    typeof value === 'object' &&
    Array.isArray((value as { data?: unknown }).data)
  );
}

export function ComputedFigureView({
  title,
  caption,
  label = 'computed',
  source,
  plotly,
  imageSrc,
  imageAlt,
  code,
  onEditCode,
  height = 460,
  compact = false,
  unavailableNote,
}: ComputedFigureViewProps) {
  const [focused, setFocused] = useState(false);
  const [notebookBusy, setNotebookBusy] = useState(false);
  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);
  const surfaceColor = chartSurface(activeTheme).background;
  const figure = isPlotly(plotly) ? plotly : null;
  const hasImage = Boolean(imageSrc);

  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFocused(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focused]);

  if (!figure && !hasImage) {
    return (
      <div className="glass-card-subtle flex flex-wrap items-center gap-2 rounded-xl px-3 py-2.5">
        <span className="rounded border border-border/50 bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground/80">
          UNAVAILABLE
        </span>
        <span className="min-w-0 flex-1 text-[11.5px] text-muted-foreground/80">
          {unavailableNote ?? 'The computed figure could not be resolved from the Artifact Center.'}
        </span>
      </div>
    );
  }

  const handleEdit = async () => {
    if (!onEditCode || notebookBusy) return;
    setNotebookBusy(true);
    try {
      await Promise.resolve(onEditCode());
    } finally {
      setNotebookBusy(false);
    }
  };

  const body = (
    <div className="w-full space-y-2">
      {figure ? (
        <PlotlyChart
          figure={figure}
          height={
            focused
              ? typeof window !== 'undefined'
                ? Math.round(window.innerHeight * 0.74)
                : 620
              : height
          }
          alt={title ?? imageAlt ?? 'Computed figure'}
          className="w-full"
        />
      ) : (
        <img
          src={imageSrc ?? ''}
          alt={imageAlt ?? title ?? 'Computed figure'}
          style={{ backgroundColor: surfaceColor }}
          className={cn(
            'mx-auto block w-auto max-w-full rounded-lg object-contain',
            focused ? 'max-h-[74vh]' : compact ? 'max-h-[340px]' : 'max-h-[540px]',
          )}
          loading="lazy"
        />
      )}
    </div>
  );

  const card = (
    <div
      className={cn(
        'w-full',
        focused && 'mx-auto flex max-h-full max-w-[1500px] flex-col',
      )}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-medium tracking-wide text-primary">
          {label === 'computed' ? 'Worked out by Eclipse' : label}
        </span>
        {title && (
          <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
            {title}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {onEditCode && (
            <button
              type="button"
              onClick={() => void handleEdit()}
              aria-label="Open in Notebook"
              title="Open this figure's code in the notebook"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border/50 px-2 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
              disabled={notebookBusy}
            >
              {notebookBusy ? <Loader2 size={12} className="animate-spin" /> : <Code size={12} />}
              <span>Open in Notebook</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setFocused((value) => !value)}
            aria-label={focused ? 'Leave focus view' : 'Open focus view'}
            aria-pressed={focused}
            title={focused ? 'Leave focus view' : 'Open focus view'}
            className="flex h-6 w-6 items-center justify-center rounded-md border border-border/50 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          >
            {focused ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          {focused && (
            <button
              type="button"
              onClick={() => setFocused(false)}
              aria-label="Close focus view"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-border/50 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <X size={12} />
            </button>
          )}
        </span>
      </div>
      <div
        className="glass-card-subtle rounded-xl border border-white/[0.06] p-2.5"
        style={{ backgroundColor: surfaceColor }}
      >
        {body}
      </div>
      {(caption || source) && (
        <p className="mt-1 text-[10px] text-muted-foreground/60">
          {caption}
          {caption && source ? ' · ' : ''}
          {source}
        </p>
      )}
    </div>
  );

  if (!focused || typeof document === 'undefined') return card;
  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex flex-col bg-black/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title ? `Computed figure: ${title}` : 'Computed figure focus view'}
      onClick={() => setFocused(false)}
      data-testid="computed-figure-focus"
    >
      {card}
    </div>,
    document.body,
  );
}

export function ComputedFigureBlockView({
  block,
  compact,
}: {
  block: ComputedFigureBlock;
  compact?: boolean;
}) {
  const notebook = useNotebook();
  const artifact = block.artifact;
  const imageSrc = artifact?.url
    ? artifact.url
    : artifact?.artifactId
      ? `/api/artifacts/${encodeURIComponent(artifact.artifactId)}/download?inline=1`
      : null;
  const plotly = block.plotly
    ? ({ data: block.plotly.data, layout: block.plotly.layout ?? {} } as PlotlyFigure)
    : null;
  const starterCode = block.code?.trim()
    ? block.code
    : `# Computed figure${block.title ? `: ${block.title}` : ''}\n# Paste or re-run the code that produced this figure.\n`;
  const onEditCode = notebook ? () => notebook.openWithCode(starterCode) : undefined;
  return (
    <ComputedFigureView
      title={block.title}
      caption={block.caption}
      label={block.label || 'computed'}
      source={block.source}
      plotly={plotly}
      imageSrc={imageSrc}
      imageAlt={artifact?.name ?? block.title ?? 'Computed figure'}
      code={block.code}
      onEditCode={onEditCode}
      compact={compact}
      unavailableNote={
        artifact && !imageSrc
          ? `Artifact reference ${artifact.name} has no artifact id to resolve.`
          : undefined
      }
    />
  );
}

export default ComputedFigureView;
