'use client';

// Vertical drawing-tool rail for the Terminal › Charts page. Keeps all 31
// drawing tools one click away beside the chart instead of a top strip.

import React, { useState } from 'react';
import { cn } from '@/lib/utils';
import type { DrawingStyle, DrawingToolMode } from '@/lib/chart/types';
import {
  ArrowUpRight, Brush, ChartLine, Circle, Copy, Diamond, Eye, EyeOff, Heart, Hexagon, Highlighter,
  Lock, Magnet, Marquee, Minus, MousePointer2, Octagon, Palette, Pentagon, Plus, Rectangle, Redo2, Ruler, Spline, Square,
  Star, Target, Trash2, TrendingDown, TrendingUp, Triangle, Type, Undo2,
} from '@/lib/icons';

interface DrawToolItem {
  id: DrawingToolMode;
  label: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  rotate?: boolean;
}

const GROUPS: Array<{ label: string; items: DrawToolItem[] }> = [
  {
    label: 'Select',
    items: [{ id: 'cursor', label: 'Cursor', Icon: MousePointer2 }],
  },
  {
    label: 'Lines',
    items: [
      { id: 'trendline', label: 'Trend line', Icon: TrendingUp },
      { id: 'extended-line', label: 'Extended line', Icon: TrendingUp },
      { id: 'info-line', label: 'Info line', Icon: Ruler },
      { id: 'ray', label: 'Ray', Icon: Spline },
      { id: 'horizontal', label: 'Price level', Icon: Minus },
      { id: 'horizontal-ray', label: 'Horizontal ray', Icon: ArrowUpRight },
      { id: 'vertical', label: 'Time line', Icon: Minus, rotate: true },
      { id: 'parallel-channel', label: 'Parallel channel', Icon: Spline },
      { id: 'pitchfork', label: 'Pitchfork', Icon: Spline },
    ],
  },
  {
    label: 'Shapes',
    items: [
      { id: 'rectangle', label: 'Box / zone', Icon: Square },
      { id: 'square', label: 'Square', Icon: Square },
      { id: 'circle', label: 'Circle', Icon: Circle },
      { id: 'oval', label: 'Oval', Icon: Circle },
      { id: 'triangle', label: 'Triangle', Icon: Triangle },
      { id: 'free-triangle', label: 'Free triangle', Icon: Triangle },
      { id: 'parallelogram', label: 'Parallelogram', Icon: Rectangle },
      { id: 'octagon', label: 'Octagon', Icon: Octagon },
      { id: 'diamond', label: 'Diamond', Icon: Diamond },
      { id: 'pentagon', label: 'Pentagon', Icon: Pentagon },
      { id: 'hexagon', label: 'Hexagon', Icon: Hexagon },
      { id: 'star', label: 'Star', Icon: Star },
      { id: 'cross', label: 'Cross', Icon: Plus },
      { id: 'arrow-block', label: 'Arrow block', Icon: ArrowUpRight },
      { id: 'wedge', label: 'Wedge', Icon: Triangle },
      { id: 'heart', label: 'Heart', Icon: Heart },
    ],
  },
  {
    label: 'Notes',
    items: [
      { id: 'text', label: 'Note', Icon: Type },
      { id: 'callout', label: 'Callout', Icon: Type },
      { id: 'price-label', label: 'Price label', Icon: Minus },
      { id: 'arrow', label: 'Arrow', Icon: ArrowUpRight },
      { id: 'brush', label: 'Brush', Icon: Brush },
      { id: 'highlighter', label: 'Highlighter', Icon: Highlighter },
    ],
  },
  {
    label: 'Analysis',
    items: [
      { id: 'fibonacci', label: 'Fibonacci retracement', Icon: ChartLine },
      { id: 'fib-extension', label: 'Fibonacci extension', Icon: ChartLine },
      { id: 'anchored-vwap', label: 'Anchored VWAP', Icon: ChartLine },
      { id: 'measure', label: 'Measure', Icon: Ruler },
      { id: 'price-range', label: 'Price range', Icon: Ruler },
      { id: 'date-range', label: 'Date range', Icon: Ruler },
      { id: 'long-position', label: 'Long position (2R)', Icon: Target },
      { id: 'short-position', label: 'Short position (2R)', Icon: TrendingDown },
    ],
  },
];

export interface ChartsDrawRailProps {
  tool: DrawingToolMode;
  onTool: (tool: DrawingToolMode) => void;
  drawingCount: number;
  /** Magnet mode: snap anchors to nearest bar OHLC. */
  magnet?: boolean;
  onToggleMagnet?: () => void;
  /** Marquee selection mode. */
  marquee?: boolean;
  onToggleMarquee?: () => void;
  /** Current drawing style (selected drawing or default for new ones). */
  style?: Partial<DrawingStyle>;
  onStyleChange?: (patch: Partial<DrawingStyle>) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onToggleLock?: () => void;
  onToggleVisibility?: () => void;
}

const STYLE_COLORS = ['#b4ff42', '#38bdf8', '#fbbf24', '#fb7185', '#a78bfa', '#fafafa'];
const STYLE_WIDTHS = [1, 1.5, 2.5];

export function ChartsDrawRail({
  tool, onTool, drawingCount, magnet = false, onToggleMagnet,
  marquee = false, onToggleMarquee, style, onStyleChange,
  onUndo, onRedo, onDelete, onDuplicate, onToggleLock, onToggleVisibility,
}: ChartsDrawRailProps) {
  const [styleOpen, setStyleOpen] = useState(false);
  const activeColor = style?.color ?? '#b4ff42';
  const activeWidth = style?.width ?? 1.5;
  const activeLineStyle = style?.lineStyle ?? 'solid';
  return (
    <aside
      aria-label="Drawing tools"
      data-charts-draw-rail
      className="glass-card flex w-10 shrink-0 flex-col items-center rounded-xl border border-white/[0.06] bg-black/40 py-1"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {GROUPS.map((group, gi) => (
        <div key={group.label} className="flex w-full flex-col items-center gap-0.5">
          {gi > 0 && <span className="my-1 h-px w-5 shrink-0 bg-white/10" aria-hidden />}
          {group.items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onTool(item.id)}
              aria-pressed={tool === item.id}
              aria-label={item.label}
              title={item.label}
              className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer',
                tool === item.id
                  ? 'bg-foreground/15 text-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <item.Icon size={14} className={item.rotate ? 'rotate-90' : undefined} />
            </button>
          ))}
          {gi === 0 && onToggleMagnet && (
            <button
              type="button"
              onClick={onToggleMagnet}
              aria-pressed={magnet}
              aria-label="Magnet (snap to OHLC)"
              title="Magnet: snap drawing anchors to the nearest bar OHLC"
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-[3px] transition-colors cursor-pointer',
                magnet
                  ? 'bg-foreground/15 text-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <Magnet size={13} />
            </button>
          )}
          {gi === 0 && onToggleMarquee && (
            <button
              type="button"
              onClick={onToggleMarquee}
              aria-pressed={marquee}
              aria-label="Marquee select"
              title="Marquee: drag a box to select drawings"
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-[3px] transition-colors cursor-pointer',
                marquee
                  ? 'bg-foreground/15 text-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <Marquee size={13} />
            </button>
          )}
          {gi === 0 && onStyleChange && (
            <button
              type="button"
              onClick={() => setStyleOpen((open) => !open)}
              aria-pressed={styleOpen}
              aria-label="Drawing style"
              title="Drawing style: colour, width and line style (applies to selection or new drawings)"
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-[3px] transition-colors cursor-pointer',
                styleOpen
                  ? 'bg-foreground/15 text-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <Palette size={13} />
            </button>
          )}
          {gi === 0 && styleOpen && onStyleChange && (
            <div className="flex w-full flex-col items-center gap-1 border-y border-white/10 py-1" data-drawing-style-panel>
              {STYLE_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => onStyleChange({ color })}
                  aria-label={`Line colour ${color}`}
                  title={color}
                  className={cn(
                    'h-3.5 w-3.5 rounded-full border transition-transform cursor-pointer',
                    activeColor === color ? 'scale-110 border-white' : 'border-white/20',
                  )}
                  style={{ backgroundColor: color }}
                />
              ))}
              <div className="flex flex-col items-center gap-0.5">
                {STYLE_WIDTHS.map((width) => (
                  <button
                    key={width}
                    type="button"
                    onClick={() => onStyleChange({ width })}
                    aria-label={`Line width ${width}`}
                    title={`Width ${width}`}
                    className={cn(
                      'flex h-4 w-5 items-center justify-center rounded-[2px] cursor-pointer',
                      activeWidth === width ? 'bg-foreground/20' : 'hover:bg-accent/40',
                    )}
                  >
                    <span className="block w-3.5 rounded bg-muted-foreground" style={{ height: Math.max(1, Math.round(width)) }} />
                  </button>
                ))}
              </div>
              {(['solid', 'dashed', 'dotted'] as const).map((lineStyle) => (
                <button
                  key={lineStyle}
                  type="button"
                  onClick={() => onStyleChange({ lineStyle })}
                  aria-label={`Line style ${lineStyle}`}
                  title={lineStyle}
                  className={cn(
                    'h-4 w-5 rounded-[2px] cursor-pointer',
                    activeLineStyle === lineStyle ? 'bg-foreground/20' : 'hover:bg-accent/40',
                  )}
                >
                  <span
                    className="mx-auto block w-3.5 border-t border-muted-foreground"
                    style={{ borderTopStyle: lineStyle }}
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      </div>
      {(onUndo || onRedo || onDelete || onDuplicate || onToggleLock || onToggleVisibility) && (
        <div className="mt-1 flex w-full shrink-0 flex-col items-center gap-0.5 border-t border-white/10 px-1 pt-1" data-draw-manage>
          {onUndo && (
            <button type="button" onClick={onUndo} aria-label="Undo drawing" title="Undo (Ctrl+Z)" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"><Undo2 size={14} /></button>
          )}
          {onRedo && (
            <button type="button" onClick={onRedo} aria-label="Redo drawing" title="Redo (Ctrl+Shift+Z)" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"><Redo2 size={14} /></button>
          )}
          {onDuplicate && (
            <button type="button" onClick={onDuplicate} aria-label="Duplicate drawing" title="Duplicate selected" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"><Copy size={14} /></button>
          )}
          {onToggleLock && (
            <button type="button" onClick={onToggleLock} aria-label="Lock drawing" title="Lock / unlock selected" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"><Lock size={14} /></button>
          )}
          {onToggleVisibility && (
            <button type="button" onClick={onToggleVisibility} aria-label="Toggle drawing visibility" title="Show / hide selected" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"><Eye size={14} /></button>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete} aria-label="Delete drawing" title="Delete selected (Del)" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-rose-400 cursor-pointer"><Trash2 size={14} /></button>
          )}
        </div>
      )}
      <span
        className="shrink-0 pt-1 text-[9px] tabular-nums text-muted-foreground/60"
        title={drawingCount > 0 ? `${drawingCount} drawing${drawingCount === 1 ? '' : 's'}` : 'No drawings'}
      >
        {drawingCount > 0 ? drawingCount : ''}
      </span>
    </aside>
  );
}
