'use client';

// ── ChatSplitHost — the pane grid for chat split view ─────────────────────────
// Lays out 2..4 chat panes, draws the focus frame and owns the column/row
// splitters. Layout maths stay in `lib/desktop/split-layout.ts`; this file only
// turns a `SplitState` into CSS. No page/screen is mounted twice — v1 panes are
// chat surfaces, whose per-conversation state is already isolated.

import { useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { SplitRatios, SplitState } from '@/lib/desktop/split-layout';

export interface SplitPaneDescriptor {
  tabId: string;
  title: string;
}

export interface ChatSplitHostProps {
  split: SplitState;
  panes: SplitPaneDescriptor[];
  renderPane: (pane: SplitPaneDescriptor, index: number) => ReactNode;
  onResize: (axis: 'cols' | 'rows', firstPercent: number) => void;
}

function Splitter({
  axis,
  ratio,
  onResize,
}: {
  axis: 'cols' | 'rows';
  ratio: number;
  onResize: (axis: 'cols' | 'rows', firstPercent: number) => void;
}) {
  const dragging = useRef(false);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging.current = true;
    const target = event.currentTarget;
    try { target.setPointerCapture(event.pointerId); } catch { /* best effort */ }
    const parent = target.parentElement;
    if (!parent) return;
    // Measure the CONTENT box (the flex row/column that holds the panes), so the
    // percent matches the divider's position rather than the padded host.
    const rect = parent.getBoundingClientRect();
    const move = (moveEvent: PointerEvent) => {
      if (!dragging.current) return;
      const percent = axis === 'cols'
        ? ((moveEvent.clientX - rect.left) / rect.width) * 100
        : ((moveEvent.clientY - rect.top) / rect.height) * 100;
      onResize(axis, percent);
    };
    const up = () => {
      dragging.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, [axis, onResize]);

  return (
    <div
      role="separator"
      aria-orientation={axis === 'cols' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(ratio)}
      aria-valuemin={10}
      aria-valuemax={90}
      tabIndex={0}
      onPointerDown={onPointerDown}
      className={cn(
        // A real grab handle: a 7px strip with a 1px line centred in it. The
        // previous 1px divider was almost impossible to hit with the pointer.
        'group/splitter relative z-20 flex shrink-0 touch-none select-none items-center justify-center',
        axis === 'cols' ? 'w-[7px] cursor-col-resize' : 'h-[7px] cursor-row-resize',
      )}
      title={axis === 'cols' ? 'Drag to resize panes' : 'Drag to resize rows'}
    >
      <span
        aria-hidden
        className={cn(
          'bg-white/[0.08] transition-colors group-hover/splitter:bg-primary/50',
          axis === 'cols' ? 'h-full w-px' : 'h-px w-full',
        )}
      />
    </div>
  );
}

export function ChatSplitHost({ split, panes, renderPane, onResize }: ChatSplitHostProps) {
  const frame = (pane: SplitPaneDescriptor, index: number) => {
    const focused = pane.tabId === split.focused;
    return (
      <section
        key={pane.tabId}
        data-pane-tab={pane.tabId}
        className={cn(
          // `flex-1` + `h-full w-full` are load-bearing: without them the
          // section sizes to its content, and its ChatPane (w-full/h-full)
          // overflows or collapses instead of filling its slot.
          'relative flex h-full w-full min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border bg-black/10',
          focused
            ? 'border-primary/35 shadow-[inset_0_0_0_1px_rgba(120,180,255,0.10)]'
            : 'border-white/[0.06]',
        )}
      >
        {renderPane(pane, index)}
      </section>
    );
  };

  const ratios: SplitRatios = split.ratios || { cols: [50, 50], rows: [50, 50] };

  if (split.kind === 'columns' || (split.kind === 'grid' && panes.length === 2)) {
    const first = panes[0];
    const rest = panes.slice(1);
    return (
      <div className="flex h-full w-full min-h-0 gap-1.5 p-1.5">
        <div className="flex h-full min-h-0 min-w-0" style={{ width: `${ratios.cols[0]}%` }}>
          {first ? frame(first, 0) : null}
        </div>
        <Splitter axis="cols" ratio={ratios.cols[0]} onResize={onResize} />
        <div className="flex h-full flex-1 min-h-0 min-w-0 gap-1.5">
          {rest.map((pane, index) => frame(pane, index + 1))}
        </div>
      </div>
    );
  }

  if (split.kind === 'rows') {
    return (
      <div className="flex h-full w-full min-h-0 flex-col gap-1.5 p-1.5">
        <div className="flex w-full min-h-0 min-w-0" style={{ height: `${ratios.rows[0]}%` }}>
          {panes[0] ? frame(panes[0], 0) : null}
        </div>
        <Splitter axis="rows" ratio={ratios.rows[0]} onResize={onResize} />
        <div className="flex w-full flex-1 min-h-0 min-w-0">
          {panes[1] ? frame(panes[1], 1) : null}
        </div>
      </div>
    );
  }

  // grid: 2×2. Three panes leave the bottom-right slot for the next action; we
  // let the third span the full bottom row instead of showing a dead cell.
  return (
    <div className="grid h-full w-full min-h-0 gap-1.5 p-1.5" style={{ gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr' }}>
      {panes.map((pane, index) => (
        <div
          key={pane.tabId}
          className={cn('flex h-full min-h-0 w-full min-w-0', panes.length === 3 && index === 2 && 'col-span-2')}
        >
          {frame(pane, index)}
        </div>
      ))}
    </div>
  );
}
