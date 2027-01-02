'use client';

// ── ChatSplitHost — the recursive pane host for split view ───────────────────
// Turns a `SplitState` tree into nested flex rows/columns, draws the focus
// frame and owns one resizable divider per split node. Layout maths stay in
// `lib/desktop/split-layout.ts`; this file only renders the tree. Panes are
// chat surfaces, whose per-conversation state is already isolated.

import { useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { isLeaf, type LayoutNode, type SplitNode, type SplitState } from '@/lib/desktop/split-layout';

export interface ChatSplitHostProps {
  split: SplitState;
  renderPane: (tabId: string) => ReactNode;
  onResize: (nodeId: string, firstPercent: number) => void;
}

function Splitter({
  axis,
  ratio,
  onResize,
}: {
  axis: 'row' | 'column';
  ratio: number;
  onResize: (firstPercent: number) => void;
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
    // Measure the CONTENT box (the flex container that holds the panes), so the
    // percent matches the divider's position rather than the padded host.
    const rect = parent.getBoundingClientRect();
    const move = (moveEvent: PointerEvent) => {
      if (!dragging.current) return;
      const percent = axis === 'row'
        ? ((moveEvent.clientX - rect.left) / rect.width) * 100
        : ((moveEvent.clientY - rect.top) / rect.height) * 100;
      onResize(percent);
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
      aria-orientation={axis === 'row' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(ratio)}
      aria-valuemin={10}
      aria-valuemax={90}
      tabIndex={0}
      onPointerDown={onPointerDown}
      className={cn(
        // A real grab handle: a 7px strip with a 1px line centred in it. The
        // previous 1px divider was almost impossible to hit with the pointer.
        'group/splitter relative z-20 flex shrink-0 touch-none select-none items-center justify-center',
        axis === 'row' ? 'w-[7px] cursor-col-resize' : 'h-[7px] cursor-row-resize',
      )}
      title={axis === 'row' ? 'Drag to resize panes' : 'Drag to resize rows'}
    >
      <span
        aria-hidden
        className={cn(
          'bg-white/[0.08] transition-colors group-hover/splitter:bg-primary/50',
          axis === 'row' ? 'h-full w-px' : 'h-px w-full',
        )}
      />
    </div>
  );
}

export function ChatSplitHost({ split, renderPane, onResize }: ChatSplitHostProps) {
  const frame = (tabId: string) => {
    const focused = tabId === split.focused;
    return (
      <section
        key={tabId}
        data-pane-tab={tabId}
        data-pane-focused={focused ? '' : undefined}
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
        {renderPane(tabId)}
      </section>
    );
  };

  const renderNode = (node: LayoutNode): ReactNode => {
    if (isLeaf(node)) return frame(node.tabId);
    return renderSplit(node);
  };

  const renderSplit = (node: SplitNode): ReactNode => {
    const horizontal = node.axis === 'row';
    const [first, second] = node.children;
    return (
      <div
        key={node.id}
        className={cn(
          'flex h-full w-full min-h-0 min-w-0 gap-1.5 p-1.5',
          horizontal ? 'flex-row' : 'flex-col',
        )}
      >
        <div
          className="flex min-h-0 min-w-0"
          style={{ flexGrow: node.sizes[0], flexShrink: 1, flexBasis: 0 }}
        >
          {renderNode(first)}
        </div>
        <Splitter
          axis={node.axis}
          ratio={node.sizes[0]}
          onResize={(firstPercent) => onResize(node.id, firstPercent)}
        />
        <div
          className="flex min-h-0 min-w-0"
          style={{ flexGrow: node.sizes[1], flexShrink: 1, flexBasis: 0 }}
        >
          {renderNode(second)}
        </div>
      </div>
    );
  };

  if (!split.root) return null;
  return <div className="h-full w-full min-h-0 min-w-0">{renderNode(split.root)}</div>;
}
