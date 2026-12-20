// ── PixelAvatar ──────────────────────────────────────────────────────────────
// Renders a bot's HD 128×128 pixel portrait from the cached hi-bit composer
// (`pixel-hd-composer.ts`) onto a crisp nearest-neighbor <canvas>, with zero
// per-render SVG DOM overhead. Falls back cleanly to a static inline SVG during
// SSR or in test environments without Canvas 2D.

'use client';

import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  PIXEL_CLOSED_EYES,
  type PixelSpec,
} from '@/lib/bots/pixel';
import {
  getHdPortraitBundle,
  HD_FULL_RECT,
  HD_HEAD_CROP_RECT,
} from '@/lib/bots/pixel-engine/pixel-hd-composer';
import type { GhostMood } from '@/lib/bots/ghost-mood';

/** Below this rendered size a full bust loses the face, so crop to the head. */
const HEAD_CROP_BELOW = 44;

export interface PixelAvatarProps {
  spec: PixelSpec;
  /** Rendered pixel size (square). Defaults to 48. */
  size?: number;
  className?: string;
  /** Accessible label; when set the avatar exposes an image role. */
  title?: string;
  /** Expression the live wrapper animates. Absent = no mood attribute. */
  mood?: GhostMood;
  /**
   * `auto` crops to the head below 44px so small avatars stay readable;
   * `head` always crops; `full` always draws the whole bust.
   */
  crop?: 'auto' | 'full' | 'head';
}

export function PixelAvatar({
  spec,
  size = 48,
  className,
  title,
  mood,
  crop = 'auto',
}: PixelAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canvasOk, setCanvasOk] = useState(true);
  const headOnly = crop === 'head' || (crop === 'auto' && size < HEAD_CROP_BELOW);
  const eyesClosed = PIXEL_CLOSED_EYES.has(spec.eyes);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCanvasOk(false);
      return;
    }
    const bundle = getHdPortraitBundle(spec);
    if (!bundle) {
      setCanvasOk(false);
      return;
    }
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
    const backing = Math.max(64, Math.min(256, Math.round(size * dpr)));
    if (canvas.width !== backing || canvas.height !== backing) {
      canvas.width = backing;
      canvas.height = backing;
    }
    const src = headOnly ? HD_HEAD_CROP_RECT : HD_FULL_RECT;
    ctx.clearRect(0, 0, backing, backing);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bundle.flat, src.x, src.y, src.w, src.h, 0, 0, backing, backing);
  }, [spec, size, headOnly]);

  if (!canvasOk) {
    return (
      <span
        role={title ? 'img' : 'presentation'}
        aria-label={title}
        aria-hidden={title ? undefined : true}
        className={cn('inline-block shrink-0 rounded-xl border border-white/10', className)}
        style={{ width: size, height: size, backgroundColor: spec.outfitColor }}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={128}
      height={128}
      className={cn('be-pixel shrink-0 select-none', className)}
      style={{ width: size, height: size, imageRendering: 'pixelated' }}
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      {...(eyesClosed ? { 'data-eyes-closed': '' } : {})}
      {...(mood && mood !== 'idle' ? { 'data-mood': mood } : {})}
    />
  );
}
