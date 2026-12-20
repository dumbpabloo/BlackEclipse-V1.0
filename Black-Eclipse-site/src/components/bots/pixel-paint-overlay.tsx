// ── Freehand Pixel Paint Overlay ─────────────────────────────────────────────
// Lightweight transparent 128×128 drawing layer mounted over the Studio stage
// when Paint mode is active. Writes sparse `[x, y, hex]` edits straight into
// `spec.customOverlay` so undo/redo, Saved Faces, JSON export, and the 3D
// parallax engine all stay in sync automatically.

'use client';

import { useCallback, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { Trash2 } from '@/lib/icons';
import { PIXEL_HD_GRID, PIXEL_MAX_OVERLAY_PIXELS } from '@/lib/bots/pixel';

export interface PixelPaintOverlayProps {
  overlay?: Array<[number, number, string]>;
  onChange: (next: Array<[number, number, string]> | undefined) => void;
  className?: string;
}

const SWATCHES = [
  '#ffffff', '#facc15', '#38bdf8', '#4ade80',
  '#f43f5e', '#a855f7', '#1e293b', '#d4af37',
] as const;

export function PixelPaintOverlay({ overlay, onChange, className }: PixelPaintOverlayProps) {
  const [color, setColor] = useState<string>('#facc15');
  const [eraser, setEraser] = useState(false);
  const [brushSize, setBrushSize] = useState<1 | 2>(1);
  const [mirror, setMirror] = useState(false);
  const paintingRef = useRef(false);

  const applyAt = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const gx = Math.floor(((e.clientX - rect.left) / rect.width) * PIXEL_HD_GRID);
      const gy = Math.floor(((e.clientY - rect.top) / rect.height) * PIXEL_HD_GRID);
      if (gx < 0 || gx >= PIXEL_HD_GRID || gy < 0 || gy >= PIXEL_HD_GRID) return;

      const map = new Map<string, [number, number, string]>();
      if (overlay) {
        for (const pt of overlay) map.set(`${pt[0]},${pt[1]}`, pt);
      }

      const paintPoint = (cx: number, cy: number) => {
        for (let dy = 0; dy < brushSize; dy += 1) {
          for (let dx = 0; dx < brushSize; dx += 1) {
            const x = cx + dx;
            const y = cy + dy;
            if (x < 0 || x >= PIXEL_HD_GRID || y < 0 || y >= PIXEL_HD_GRID) continue;
            const key = `${x},${y}`;
            if (eraser) {
              map.delete(key);
            } else {
              if (!map.has(key) && map.size >= PIXEL_MAX_OVERLAY_PIXELS) continue;
              map.set(key, [x, y, color.toLowerCase()]);
            }
          }
        }
      };

      paintPoint(gx, gy);
      if (mirror) paintPoint(PIXEL_HD_GRID - 1 - gx - (brushSize - 1), gy);

      const next = [...map.values()];
      onChange(next.length > 0 ? next : undefined);
    },
    [brushSize, color, eraser, mirror, onChange, overlay],
  );

  return (
    <>
      {/* Interactive hit-layer covering the stage portrait */}
      <div
        className={cn('absolute inset-0 z-10 cursor-crosshair rounded-2xl', className)}
        onPointerDown={(e) => {
          e.preventDefault();
          paintingRef.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          applyAt(e);
        }}
        onPointerMove={(e) => {
          if (!paintingRef.current) return;
          applyAt(e);
        }}
        onPointerUp={(e) => {
          paintingRef.current = false;
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }}
        onPointerCancel={() => {
          paintingRef.current = false;
        }}
      />

      {/* Compact paint toolbar rendered outside via portal-less helper */}
      <div className="glass-card-subtle absolute -top-9 left-0 right-0 z-20 flex items-center justify-between gap-1 rounded-lg px-1.5 py-1">
        <div className="flex items-center gap-0.5">
          {SWATCHES.map((hex) => (
            <button
              key={hex}
              type="button"
              onClick={() => {
                setColor(hex);
                setEraser(false);
              }}
              aria-label={`Paint color ${hex}`}
              className={cn(
                'h-3.5 w-3.5 rounded-full border cursor-pointer',
                !eraser && color === hex ? 'border-white scale-110' : 'border-white/25',
              )}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setBrushSize((b) => (b === 1 ? 2 : 1))}
            title="Toggle brush size"
            className="rounded px-1 text-[9px] font-mono text-muted-foreground hover:text-foreground cursor-pointer"
          >
            {brushSize}px
          </button>
          <button
            type="button"
            onClick={() => setMirror((m) => !m)}
            title="Mirror X symmetry"
            className={cn(
              'rounded px-1 text-[9px] font-semibold cursor-pointer',
              mirror ? 'bg-white/[0.18] text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            M
          </button>
          <button
            type="button"
            onClick={() => setEraser((v) => !v)}
            title="Eraser"
            className={cn(
              'rounded px-1 text-[9px] font-semibold cursor-pointer',
              eraser ? 'bg-white/[0.18] text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            E
          </button>
          <button
            type="button"
            onClick={() => onChange(undefined)}
            title="Clear painted pixels"
            className="rounded p-0.5 text-muted-foreground hover:text-red-300 cursor-pointer"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>
    </>
  );
}
