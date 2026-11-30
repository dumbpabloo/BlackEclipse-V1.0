'use client';

// ── Pane splitters ────────────────────────────────────────────────────────────
// Draggable dividers between the price/volume/indicator panes. The overlay is
// pointer-events-none except for the handles, so it never steals a chart drag.
// Geometry (positions + clamps) is pure and tested in `lib/chart/panes.ts`.

import React from 'react';
import { paneBoundaries } from '@/lib/chart/panes';
import type { ChartPaneLayout } from '@/lib/chart/types';

export interface PaneSplittersProps {
  panes: ChartPaneLayout[];
  compact?: boolean;
  /** Called with the lower pane's id and its new height fraction. */
  onResize: (id: string, height: number) => void;
  /**
   * Optional splitter y positions in canvas pixels. The canvas engine computes
   * exact pane rects (px insets/gaps), so its handles must not use the
   * fractional fallback used by the ECharts provider.
   */
  tops?: number[] | null;
}

export function PaneSplitters({ panes, compact = false, onResize, tops }: PaneSplittersProps) {
  const fractional = paneBoundaries(panes, { compact });
  const boundaries =
    tops && tops.length === panes.length - 1
      ? panes.slice(1).map((pane, index) => ({ pane, top: tops[index], px: true }))
      : fractional.map((entry) => ({ ...entry, px: false }));
  if (boundaries.length === 0) return null;

  const begin = (event: React.PointerEvent<HTMLDivElement>, id: string, startHeight: number) => {
    // The handle's parent is the inset-0 overlay, so its rect is the chart area.
    const overlay = event.currentTarget.parentElement;
    const rect = overlay?.getBoundingClientRect();
    if (!rect?.height) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const move = (ev: PointerEvent) => {
      const delta = (ev.clientY - startY) / rect.height;
      onResize(id, startHeight + delta);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {boundaries.map(({ pane, top, px }) => (
        <div
          key={pane.id}
          role="separator"
          aria-orientation="horizontal"
          aria-label={`Resize ${pane.type} pane`}
          title="Drag to resize pane"
          onPointerDown={(event) => begin(event, pane.id, pane.height)}
          className="group pointer-events-auto absolute inset-x-0 flex h-2 -translate-y-1/2 cursor-row-resize items-center justify-center"
          style={{ top: px ? `${top}px` : `${Number((top * 100).toFixed(2))}%` }}
        >
          <span className="h-px w-full bg-border/40 transition-colors group-hover:bg-foreground/30" />
        </div>
      ))}
    </div>
  );
}
