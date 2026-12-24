// ── LivePixelAvatar ──────────────────────────────────────────────────────────
// Animated 3D multi-plane HD 128×128 pixel portrait backed by the shared
// `pixel-pool.ts` 90Hz Visi-grade spring engine. Supports:
//   - 3D cursor gaze + head yaw/pitch/roll parallax + hair follow-through bounce
//   - Click-and-drag rubber-band tether (releases with underdamped snap-back)
//   - Single-click poke & 3× rapid escalating dizzy reaction
//   - Double-click investor Signature Emote
//   - `listening` attentive lean while the user types in chat
//   - All 7 `GhostMood` poses + crisp hi-bit mood particles

'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { registerPixelAvatar, type PixelHandle } from '@/lib/bots/pixel-engine/pixel-pool';
import type { PixelEmote } from '@/lib/bots/pixel-engine/pixel-mood-params';
import { PixelAvatar, type PixelAvatarProps } from './pixel-avatar';

export interface LivePixelAvatarHandle {
  poke: () => void;
  emote: (emote: PixelEmote) => void;
}

export interface LivePixelAvatarProps extends PixelAvatarProps {
  /** Enables poke, rapid 3× dizzy, double-click signature emote, and drag-pull. */
  interactive?: boolean;
  /** Track pointer gaze & 3D parallax toward the cursor. Default true. */
  followPointer?: boolean;
  /** External hover state (e.g. from hovering a sidebar row). */
  hovered?: boolean;
  /** Attentive lean-in while the user is actively typing to this bot. */
  listening?: boolean;
  /** Kept for API compatibility; off-screen pausing is handled by the shared pool. */
  inViewOnly?: boolean;
  /** Render a single still frame instead of animating. */
  still?: boolean;
  /** Optional callbacks fired when the user pokes or double-clicks the avatar. */
  onPoke?: () => void;
  onEmote?: (emote: PixelEmote) => void;
}

export const LivePixelAvatar = forwardRef<LivePixelAvatarHandle, LivePixelAvatarProps>(
  function LivePixelAvatar(
    {
      spec,
      size = 48,
      className,
      title,
      mood = 'idle',
      crop = 'auto',
      interactive = false,
      followPointer = true,
      hovered = false,
      listening = false,
      still = false,
      onPoke,
      onEmote,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const handleRef = useRef<PixelHandle | null>(null);
    const dragRef = useRef<{ active: boolean; startX: number; startY: number; moved: boolean }>({
      active: false,
      startX: 0,
      startY: 0,
      moved: false,
    });
    const [selfHover, setSelfHover] = useState(false);
    const [poolFailed, setPoolFailed] = useState(false);
    const isHovered = hovered || selfHover;

    useImperativeHandle(
      ref,
      () => ({
        poke: () => handleRef.current?.poke(),
        emote: (emote) => handleRef.current?.emote(emote),
      }),
      [],
    );

    useEffect(() => {
      if (poolFailed) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const handle = registerPixelAvatar(canvas, {
        spec,
        mood,
        size,
        crop,
        hovered: isHovered,
        listening,
        followPointer,
        still,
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
      // Mount once; prop updates flow through `handle.update()`.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [poolFailed]);

    useEffect(() => {
      handleRef.current?.update({
        spec,
        mood,
        size,
        crop,
        hovered: isHovered,
        listening,
        followPointer,
        still,
      });
    }, [spec, mood, size, crop, isHovered, listening, followPointer, still]);

    if (poolFailed) {
      return (
        <PixelAvatar
          spec={spec}
          size={size}
          crop={crop}
          mood={mood}
          title={title}
          className={cn('be-pixel--live', className)}
        />
      );
    }

    const onPointerDown = interactive
      ? (e: React.PointerEvent<HTMLCanvasElement>) => {
          if (e.button !== 0) return;
          dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, moved: false };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }
      : undefined;

    const onPointerMove = interactive
      ? (e: React.PointerEvent<HTMLCanvasElement>) => {
          const d = dragRef.current;
          if (!d.active) return;
          const dx = e.clientX - d.startX;
          const dy = e.clientY - d.startY;
          if (!d.moved && Math.hypot(dx, dy) > 4) d.moved = true;
          if (d.moved) {
            handleRef.current?.setDrag(dx / 70, dy / 70);
          }
        }
      : undefined;

    const endDrag = (e?: React.PointerEvent<HTMLCanvasElement>) => {
      const d = dragRef.current;
      if (!d.active) return;
      d.active = false;
      if (e) e.currentTarget.releasePointerCapture?.(e.pointerId);
      handleRef.current?.setDrag(0, 0);
    };

    const onClick = interactive
      ? () => {
          if (dragRef.current.moved) {
            dragRef.current.moved = false;
            return;
          }
          handleRef.current?.poke();
          onPoke?.();
        }
      : undefined;

    const onDoubleClick = interactive
      ? (e: React.MouseEvent<HTMLCanvasElement>) => {
          e.preventDefault();
          handleRef.current?.emote('signature');
          onEmote?.('signature');
        }
      : undefined;

    return (
      <canvas
        ref={canvasRef}
        role={title ? 'img' : 'presentation'}
        aria-label={title}
        aria-hidden={title ? undefined : true}
        data-mood={mood}
        className={cn(
          'be-pixel be-pixel--live shrink-0 select-none bg-transparent touch-none',
          interactive && 'cursor-grab active:cursor-grabbing',
          className,
        )}
        style={{ width: size, height: size, imageRendering: 'pixelated' }}
        onPointerEnter={() => setSelfHover(true)}
        onPointerLeave={() => {
          setSelfHover(false);
          endDrag();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      />
    );
  },
);
