// ── LivePixelAvatar ──────────────────────────────────────────────────────────
// The animated layer on top of the pure `PixelAvatar` drawing. It adds ambient
// life (breathe / blink / talk) and, when asked, a click bounce. Cheap by
// construction: animation only runs while the avatar is on screen, and all
// motion is CSS keyframes that the repo's reduce-motion / animations-off kill
// switches silence. Static `PixelAvatar` remains the right choice for lists.

'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { PixelAvatar, type PixelAvatarProps } from './pixel-avatar';

export interface LivePixelAvatarProps extends PixelAvatarProps {
  /** A click gives a small squash-and-rebound. */
  interactive?: boolean;
  /** Only animate while scrolled into view. Default true. */
  inViewOnly?: boolean;
}

export function LivePixelAvatar({
  interactive = false,
  inViewOnly = true,
  className,
  mood,
  ...rest
}: LivePixelAvatarProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [active, setActive] = useState(!inViewOnly);
  const [poking, setPoking] = useState(false);

  useEffect(() => {
    if (!inViewOnly) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setActive(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setActive(entries[0]?.isIntersecting ?? true),
      { rootMargin: '80px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inViewOnly]);

  useEffect(() => {
    if (!poking) return;
    const id = window.setTimeout(() => setPoking(false), 620);
    return () => window.clearTimeout(id);
  }, [poking]);

  return (
    <span
      ref={ref}
      className="be-pixel-live inline-flex"
      data-active={active ? '' : undefined}
      data-interactive={interactive ? '' : undefined}
      data-poke={poking ? '' : undefined}
      style={interactive ? { cursor: 'pointer' } : undefined}
      onClick={
        interactive
          ? () => {
              setPoking(false);
              requestAnimationFrame(() => setPoking(true));
            }
          : undefined
      }
    >
      <PixelAvatar
        {...rest}
        mood={active ? mood : undefined}
        className={cn('be-pixel--live', className)}
      />
    </span>
  );
}
