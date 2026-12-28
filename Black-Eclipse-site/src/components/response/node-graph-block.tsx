'use client';

// ── NodeGraphBlock — selectable node/edge graph (ELK layout, wrapped labels) ──
// Shares the verified text-aware layout and SVG painter with DiagramBlock so
// both renderers stay overlap-free. Selection reveals node detail as before.

import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info, Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from '@/lib/icons';
import { NoticeCard } from './blocks';
import type { DiagramBlock as DiagramBlockType, NodeGraphBlock as NodeGraphBlockType } from '@/lib/response/contract';
import { DiagramLabelNotes, DiagramLegend, DiagramSvg } from './diagram-svg';
import { useDiagramLayout, useElementWidth } from './diagram-hooks';

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 2];
const DEFAULT_HEIGHT = 340;

export function NodeGraphBlock({ block }: { block: NodeGraphBlockType }) {
  const markerId = `nodegraph-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [containerRef, containerWidth] = useElementWidth<HTMLDivElement>(720);
  const diagramInput = useMemo<DiagramBlockType>(
    () => ({
      type: 'diagram',
      diagramType: 'flowchart',
      direction: block.direction,
      nodes: block.nodes.map((node) => ({ id: node.id, label: node.label, tone: node.tone })),
      edges: block.edges,
    }),
    [block.nodes, block.edges, block.direction],
  );
  const { layout, error } = useDiagramLayout(diagramInput, containerWidth - 24);
  const [selected, setSelected] = useState<string | null>(null);
  const [zoomIndex, setZoomIndex] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  const nodeById = useMemo(() => new Map(block.nodes.map((node) => [node.id, node])), [block.nodes]);
  const detailIds = useMemo(
    () => new Set(block.nodes.filter((node) => Boolean(node.detail)).map((node) => node.id)),
    [block.nodes],
  );
  const selectedNode = selected ? nodeById.get(selected) ?? null : null;
  const select = (id: string) => setSelected((cur) => (cur === id ? null : id));

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [expanded]);

  return (
    <figure className="w-full" ref={containerRef}>
      {block.title && (
        <figcaption className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-foreground">
          <span className="min-w-0 break-words">{block.title}</span>
          <span className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => setZoomIndex((z) => Math.max(0, z - 1))}
              disabled={!layout || zoomIndex === 0}
              className="rounded-md border border-border/50 p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <ZoomOut size={12} />
            </button>
            <span className="w-9 text-center font-mono text-[10px] text-muted-foreground/70">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => setZoomIndex((z) => Math.min(ZOOM_STEPS.length - 1, z + 1))}
              disabled={!layout || zoomIndex === ZOOM_STEPS.length - 1}
              className="rounded-md border border-border/50 p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              aria-label="Reset zoom"
              onClick={() => setZoomIndex(1)}
              disabled={!layout}
              className="rounded-md border border-border/50 p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <RotateCcw size={12} />
            </button>
            <button
              type="button"
              aria-label="Expand graph"
              onClick={() => setExpanded(true)}
              disabled={!layout}
              className="rounded-md border border-border/50 p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
            >
              <Maximize2 size={12} />
            </button>
          </span>
        </figcaption>
      )}

      {error ? (
        <div className="glass-card-subtle rounded-xl p-3 text-[11px] text-muted-foreground">
          Graph could not be laid out: {error}
        </div>
      ) : !layout ? (
        <div
          className="glass-card-subtle flex min-h-[120px] items-center justify-center rounded-xl p-3 text-[11px] text-muted-foreground/70"
          aria-busy="true"
        >
          Laying out graph…
        </div>
      ) : (
        <>
          <div
            className="glass-card-subtle overflow-auto rounded-xl p-3"
            style={{ maxHeight: block.height ?? DEFAULT_HEIGHT }}
          >
            <div className="mx-auto w-max">
              <DiagramSvg
                layout={layout}
                markerId={markerId}
                zoom={zoom}
                interactive
                selectedId={selected}
                detailIds={detailIds}
                onSelect={select}
              />
            </div>
          </div>
          <DiagramLegend legend={layout.legend} />
          <DiagramLabelNotes layout={layout} />
        </>
      )}

      {selectedNode ? (
        <NoticeCard tone="info" icon={Info} title={selectedNode.label} className="mt-1.5">
          {selectedNode.group && <p className="text-[10px] tracking-wide text-muted-foreground/70">{selectedNode.group}</p>}
          {selectedNode.detail && <p className="mt-0.5 whitespace-pre-wrap text-[12px] text-foreground/75">{selectedNode.detail}</p>}
        </NoticeCard>
      ) : (
        <p className="mt-1 text-[10px] text-muted-foreground/60">Select a node to see its details.</p>
      )}
      {(layout?.diagnostics ?? [])
        .filter((line) => !line.startsWith('Layout switched') && !line.startsWith('Edge labels were moved'))
        .length > 0 && (
        <p className="mt-1 text-[11px] text-amber-400/80">
          {(layout?.diagnostics ?? [])
            .filter((line) => !line.startsWith('Layout switched') && !line.startsWith('Edge labels were moved'))
            .join(' ')}
        </p>
      )}

      {expanded && layout && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={block.title ? `${block.title} (expanded)` : 'Graph (expanded)'}
          className="fixed inset-0 z-[135] flex items-center justify-center bg-black/80 p-6 backdrop-blur-md"
          onClick={() => setExpanded(false)}
        >
          <div
            className="glass-card flex max-h-[90vh] w-[min(94vw,1200px)] flex-col overflow-hidden rounded-2xl border border-white/10"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-white/10 px-4 py-2">
              <span className="text-sm font-semibold text-foreground">{block.title || 'Graph'}</span>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Minimize2 size={12} />
                <span>Close</span>
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto p-6">
              <div className="mx-auto w-max">
                <DiagramSvg
                  layout={layout}
                  markerId={`${markerId}-full`}
                  interactive
                  selectedId={selected}
                  detailIds={detailIds}
                  onSelect={select}
                />
              </div>
              <DiagramLegend legend={layout.legend} />
              <DiagramLabelNotes layout={layout} />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </figure>
  );
}

export default NodeGraphBlock;
