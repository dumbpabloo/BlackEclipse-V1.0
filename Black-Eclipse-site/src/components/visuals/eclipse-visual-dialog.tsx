'use client';

/**
 * Fullscreen portal dialog for published inline visuals with reflowing zoom
 * (0.5× – 2.0×, step 0.25×), Escape close, and focus restoration.
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minimize2 } from '@/lib/icons';
import { VisualProvenanceBadge, type VisualProvenance } from './visual-provenance-badge';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_STEP = 0.25;

export function EclipseVisualDialog({
  open,
  title,
  provenance,
  dataSources,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  provenance: VisualProvenance;
  dataSources?: string[];
  onClose: () => void;
  children: (zoom: number) => React.ReactNode;
}) {
  const [zoom, setZoom] = useState(1);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${title} (fullscreen)`}
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/75 p-4 backdrop-blur-md focus:outline-none"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div className="glass-card flex h-[90vh] w-[min(92vw,1200px)] flex-col overflow-hidden rounded-2xl border border-white/10">
        <header className="flex shrink-0 items-center gap-2 border-b border-white/10 px-4 py-2.5">
          <h4 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{title}</h4>
          <VisualProvenanceBadge provenance={provenance} dataSources={dataSources} />
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 px-1 py-0.5 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(ZOOM_MIN, Number((z - ZOOM_STEP).toFixed(2))))}
              className="px-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
              aria-label="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="min-w-[3.2rem] text-center text-foreground/90 cursor-pointer"
              title="Reset zoom"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(ZOOM_MAX, Number((z + ZOOM_STEP).toFixed(2))))}
              className="px-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
              aria-label="Zoom in"
            >
              +
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
            aria-label="Exit fullscreen"
          >
            <Minimize2 size={12} />
            <span>Close</span>
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <div
            style={{
              width: `${100 / zoom}%`,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
            }}
          >
            {children(zoom)}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
