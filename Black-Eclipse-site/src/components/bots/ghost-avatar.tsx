// ── GhostAvatar ──────────────────────────────────────────────────────────────
// Renders a crisp, HD, richly saturated, animated Ghost avatar via the single
// shared offscreen WebGL pool (`ghost-pool.ts`). Zero WebGL context exhaustion
// even with 30+ ghosts visible, never clips into half-faces on menus, reacts
// playfully on hover & click, and falls back smoothly to an animated SVG if
// WebGL is unavailable.

'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { GHOST_VARIANT_COUNT, type GhostGesture, type GhostSpec } from '@/lib/bots/ghost';
import type { GhostMood } from '@/lib/bots/ghost-mood';
import { registerGhost, type GhostHandle } from '@/lib/bots/ghost-engine/ghost-pool';
import { resolveGhostRamp } from '@/lib/bots/ghost-engine/mood-params';

export interface GhostAvatarProps {
  spec: GhostSpec;
  /** Rendered CSS pixel size (square). Defaults to 48. */
  size?: number;
  className?: string;
  /** Accessible label; when set exposes an image role. */
  title?: string;
  /** Active expression / animation mood. */
  mood?: GhostMood;
  /** Opt into the live shared HD WebGL renderer. Default true. */
  live?: boolean;
  /** Click squash-and-rebound poke. */
  interactive?: boolean;
  /** External hover state (e.g. from hovering a sidebar row). */
  hovered?: boolean;
  /** Track pointer gaze when live. Default true. */
  followPointer?: boolean;
  /** Kept for API compatibility; ghosts always frame the full silhouette cleanly. */
  crop?: 'auto' | 'full' | 'head';
  /** Render a single still frame instead of animating. */
  still?: boolean;
  /** Optional one-shot gesture trigger (bump `nonce` to replay). */
  gesture?: { kind: GhostGesture; nonce: number } | null;
  /** Optional DOM element the ghost turns its 3D head to look at. */
  targetRef?: React.RefObject<Element | null>;
}

function rgbToCss(rgb: readonly [number, number, number]): string {
  const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
  return `rgb(${r} ${g} ${b})`;
}

const SVG_BODIES: ReadonlyArray<{ l: number; r: number; top: number; bot: number; waves: number }> = [
  { l: 24, r: 96, top: 20, bot: 100, waves: 3 }, // classic
  { l: 16, r: 104, top: 26, bot: 96, waves: 2 }, // wide
  { l: 28, r: 92, top: 14, bot: 104, waves: 4 }, // tall
  { l: 30, r: 90, top: 22, bot: 100, waves: 3 }, // slim
];

function svgGhostPath(variant: number): string {
  const p = SVG_BODIES[Math.max(0, Math.min(GHOST_VARIANT_COUNT - 1, variant))];
  const radius = (p.r - p.l) / 2;
  let d =
    `M ${p.l} ${p.bot} L ${p.l} ${p.top + radius} ` +
    `A ${radius} ${radius} 0 0 1 ${p.r} ${p.top + radius} ` +
    `L ${p.r} ${p.bot}`;
  const seg = (p.r - p.l) / p.waves;
  for (let i = 0; i < p.waves; i += 1) {
    const x1 = p.r - i * seg;
    const x2 = p.r - (i + 1) * seg;
    d += ` Q ${(x1 + x2) / 2} ${p.bot + 10} ${x2} ${p.bot}`;
  }
  return `${d} Z`;
}

function StaticGhostSvg({
  spec,
  size,
  className,
  title,
  mood = 'idle',
}: Pick<GhostAvatarProps, 'spec' | 'size' | 'className' | 'title' | 'mood'>) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `be-gg-${uid}`;
  const ramp = useMemo(
    () => resolveGhostRamp(mood, spec.bodyColor, spec.accentColor, spec.midColor),
    [mood, spec.bodyColor, spec.accentColor, spec.midColor],
  );
  const path = useMemo(() => svgGhostPath(spec.variant), [spec.variant]);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={cn('be-ghost shrink-0 select-none', className)}
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-mood={mood}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="20%" y2="100%">
          <stop offset="0%" stopColor={rgbToCss(ramp.crown)} />
          <stop offset="52%" stopColor={rgbToCss(ramp.mid)} />
          <stop offset="100%" stopColor={rgbToCss(ramp.hem)} />
        </linearGradient>
      </defs>
      <g className="be-ghost__body">
        {mood === 'working' ? (
          <circle cx={60} cy={58} r={34} fill={`url(#${gradId})`} />
        ) : (
          <path d={path} fill={`url(#${gradId})`} />
        )}
        <ellipse cx={36} cy={66} rx={7} ry={4} fill="#ff5599" opacity={0.42} />
        <ellipse cx={84} cy={66} rx={7} ry={4} fill="#ff5599" opacity={0.42} />
        <g className="be-ghost__eyes" fill="#100e22">
          {spec.eyes === 2 ? (
            <>
              <path d="M 38 56 Q 46 44 54 56" fill="none" stroke="#100e22" strokeWidth={5.5} strokeLinecap="round" />
              <path d="M 66 56 Q 74 44 82 56" fill="none" stroke="#100e22" strokeWidth={5.5} strokeLinecap="round" />
            </>
          ) : (
            <>
              <rect x={39} y={spec.eyes === 4 ? 50 : 44} width={14} height={spec.eyes === 4 ? 7 : 20} rx={7} />
              <rect x={67} y={spec.eyes === 4 ? 50 : 44} width={14} height={spec.eyes === 4 ? 7 : 20} rx={7} />
              {spec.eyes !== 4 && (
                <>
                  <circle cx={43.5} cy={49.5} r={2.8} fill="#ffffff" />
                  <circle cx={71.5} cy={49.5} r={2.8} fill="#ffffff" />
                </>
              )}
            </>
          )}
        </g>
      </g>
    </svg>
  );
}

export function GhostAvatar({
  spec,
  size = 48,
  className,
  title,
  mood = 'idle',
  live = true,
  interactive = false,
  hovered = false,
  followPointer = true,
  still = false,
  gesture = null,
  targetRef,
}: GhostAvatarProps) {
  const shouldLive = live || interactive;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<GhostHandle | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const lastPetXRef = useRef<number | null>(null);
  const [selfHover, setSelfHover] = useState(false);
  const [poolFailed, setPoolFailed] = useState(false);
  const isHovered = hovered || selfHover;

  useEffect(() => {
    if (!shouldLive || poolFailed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handle = registerGhost(canvas, {
      spec,
      mood,
      size,
      hovered: isHovered,
      followPointer,
      still,
      targetEl: targetRef?.current ?? null,
    });
    if (!handle) {
      setPoolFailed(true);
      return undefined;
    }
    handleRef.current = handle;
    return () => {
      handle.destroy();
      handleRef.current = null;
    };
    // Mount once; prop updates go straight through `handle.update()`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldLive, poolFailed]);

  useEffect(() => {
    handleRef.current?.update({
      spec,
      mood,
      size,
      hovered: isHovered,
      followPointer,
      still,
      targetEl: targetRef?.current ?? null,
    });
  }, [spec, mood, size, isHovered, followPointer, still, targetRef]);

  useEffect(() => {
    if (gesture) handleRef.current?.accent(gesture.kind);
  }, [gesture]);

  if (!shouldLive || poolFailed) {
    return (
      <StaticGhostSvg
        spec={spec}
        size={size}
        className={className}
        title={title}
        mood={mood}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={cn(
        'be-ghost-canvas shrink-0 select-none bg-transparent',
        interactive && 'cursor-pointer',
        className,
      )}
      // NOTE: Do NOT set JSX width/height props here — the shared HD pool owns
      // the canvas backing resolution (supersampled 2x-3x DPR, min 128px).
      style={{ width: size, height: size, background: 'transparent' }}
      onPointerEnter={() => setSelfHover(true)}
      onPointerLeave={() => {
        setSelfHover(false);
        dragOriginRef.current = null;
        lastPetXRef.current = null;
        handleRef.current?.setDrag(0, 0);
      }}
      onPointerDown={
        interactive
          ? (e) => {
              dragOriginRef.current = { x: e.clientX, y: e.clientY };
            }
          : undefined
      }
      onPointerMove={
        interactive
          ? (e) => {
              // Mochi drag-stretch while holding pointer down
              if (dragOriginRef.current) {
                const dx = (e.clientX - dragOriginRef.current.x) / 60;
                const dy = (dragOriginRef.current.y - e.clientY) / 60;
                handleRef.current?.setDrag(dx, dy);
                return;
              }
              // Gentle crown petting detection (top 45% of ghost)
              const rect = e.currentTarget.getBoundingClientRect();
              const relY = (e.clientY - rect.top) / Math.max(rect.height, 1);
              if (relY < 0.45) {
                if (lastPetXRef.current !== null && Math.abs(e.clientX - lastPetXRef.current) > 8) {
                  handleRef.current?.pet();
                  lastPetXRef.current = e.clientX;
                } else if (lastPetXRef.current === null) {
                  lastPetXRef.current = e.clientX;
                }
              }
            }
          : undefined
      }
      onPointerUp={
        interactive
          ? () => {
              dragOriginRef.current = null;
              handleRef.current?.setDrag(0, 0);
            }
          : undefined
      }
      onClick={interactive ? () => handleRef.current?.poke() : undefined}
    />
  );
}
