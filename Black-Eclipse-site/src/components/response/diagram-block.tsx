'use client';

// ── DiagramBlock — static node/edge diagram (ELK layout, wrapped labels) ─────
// Layout is measured from wrapped text and verified for zero overlaps; long or
// dense graphs fall back to a numbered edge-label legend under the SVG.

import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2 } from '@/lib/icons';
import type { DiagramBlock as DiagramBlockType } from '@/lib/response/contract';
import { cn } from '@/lib/utils';
import { DiagramLabelNotes, DiagramLegend, DiagramSvg } from './diagram-svg';
import { useDiagramLayout, useElementWidth } from './diagram-hooks';

export interface DiagramBlockProps {
  block: DiagramBlockType;
  className?: string;
}

function ExpandableDiagram({
  block,
  layout,
  markerId,
  expanded,
  onClose,
}: {
  block: DiagramBlockType;
  layout: NonNullable<ReturnType<typeof useDiagramLayout>['layout']>;
  markerId: string;
  expanded: boolean;
  onClose: () => void;
}) {
  return (
    <>
      <div className="glass-card-subtle overflow-auto rounded-xl p-3">
        <div className="mx-auto w-max">
          <DiagramSvg layout={layout} markerId={markerId} zoom={1} />
        </div>
      </div>
      <DiagramLegend legend={layout.legend} />
      <DiagramLabelNotes layout={layout} />

      {expanded && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={block.title ? `${block.title} (expanded)` : 'Diagram (expanded)'}
          className="fixed inset-0 z-[135] flex items-center justify-center bg-black/80 p-6 backdrop-blur-md"
          onClick={onClose}
        >
          <div
            className="glass-card flex max-h-[90vh] w-[min(94vw,1200px)] flex-col overflow-hidden rounded-2xl border border-white/10"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-white/10 px-4 py-2">
              <span className="text-sm font-semibold text-foreground">{block.title || 'Diagram'}</span>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Minimize2 size={12} />
                <span>Close</span>
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-auto p-6">
              <div className="mx-auto w-max">
                <DiagramSvg layout={layout} markerId={`${markerId}-full`} zoom={1} />
              </div>
              <DiagramLegend legend={layout.legend} />
              <DiagramLabelNotes layout={layout} />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function DiagramBlock({ block, className }: DiagramBlockProps) {
  const markerId = `diagram-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const describedBy = `diagram-alt-${block.id ?? markerId}`;
  const [containerRef, containerWidth] = useElementWidth<HTMLDivElement>(720);
  const { layout, error } = useDiagramLayout(block, containerWidth - 24);
  const [expanded, setExpanded] = useState(false);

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

  const visibleDiagnostics = (layout?.diagnostics ?? []).filter(
    (line) => !line.startsWith('Layout switched') && !line.startsWith('Edge labels were moved'),
  );

  return (
    <figure className={cn('w-full', className)} ref={containerRef}>
      {(block.title || layout) && (
        <figcaption className="mb-2 flex items-center justify-between gap-2 text-sm font-semibold text-foreground">
          <span className="min-w-0 break-words">{block.title}</span>
          {layout && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label="Expand diagram"
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground hover:bg-white/5 hover:text-foreground cursor-pointer"
            >
              <Maximize2 size={11} />
              <span>Expand</span>
            </button>
          )}
        </figcaption>
      )}

      {error ? (
        <div className="glass-card-subtle rounded-xl p-3 text-[11px] text-muted-foreground">
          <p>Diagram could not be laid out: {error}</p>
          {block.description && <p className="mt-1">{block.description}</p>}
        </div>
      ) : !layout ? (
        <div
          className="glass-card-subtle flex min-h-[120px] items-center justify-center rounded-xl p-3 text-[11px] text-muted-foreground/70"
          aria-busy="true"
        >
          Laying out diagram…
        </div>
      ) : (
        <ExpandableDiagram
          block={block}
          layout={layout}
          markerId={markerId}
          expanded={expanded}
          onClose={() => setExpanded(false)}
        />
      )}

      <figcaption id={describedBy} className="sr-only">
        {block.description ?? `Diagram with ${block.nodes.length} nodes and ${block.edges.length} edges.`}
      </figcaption>
      {visibleDiagnostics.length > 0 && (
        <p className="mt-1 text-[11px] text-amber-400/80">{visibleDiagnostics.join(' ')}</p>
      )}
    </figure>
  );
}

export default DiagramBlock;
