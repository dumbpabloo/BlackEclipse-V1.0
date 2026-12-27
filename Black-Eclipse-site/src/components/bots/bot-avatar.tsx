'use client';

// ── BotAvatar ────────────────────────────────────────────────────────────────
// The one place a bot's identity picture is rendered. Prefers an uploaded photo
// (data URL, stored on the client) and otherwise falls back to the deterministic
// pixel character. Every bot surface uses this so an uploaded photo and a
// customized character can never render inconsistently between the list, chat
// and sidebar.

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { GhostAvatar } from '@/components/bots/ghost-avatar';
import { PixelAvatar } from '@/components/bots/pixel-avatar';
import { LivePixelAvatar } from '@/components/bots/live-pixel-avatar';
import { avatarModeFor, useBotAvatarStore } from '@/lib/bots/avatar-store';
import { ghostSpecFromId } from '@/lib/bots/ghost';
import type { PixelSpec } from '@/lib/bots/pixel';
import type { GhostMood } from '@/lib/bots/ghost-mood';

export interface BotAvatarProps {
  botId: string;
  spec: PixelSpec;
  /** Rendered pixel size (square). Defaults to 48. */
  size?: number;
  className?: string;
  /** Accessible label; when set the picture exposes an image role. */
  title?: string;
  /**
   * Opt into the ambient animated character (blink / breathe / talk). Off by
   * default so list rows and icons stay cheap and static. An uploaded photo is
   * unaffected.
   */
  live?: boolean;
  /** Click bounce; implies `live`. */
  interactive?: boolean;
  /** Only animate while on screen. Default true. */
  inViewOnly?: boolean;
  /** Expression (only meaningful with `live`). */
  mood?: GhostMood;
  /** External hover state (e.g. hovering a sidebar row). */
  hovered?: boolean;
  /** Attentive lean-in while the user is actively typing to this bot. */
  listening?: boolean;
  /**
   * Paused bots rest in cold storage: the avatar renders static (no WebGL /
   * live animation) and drains to greyscale. Style details live in
   * `globals.css` under `.be-paused-avatar`.
   */
  paused?: boolean;
}

export function BotAvatar({
  botId,
  spec,
  size = 48,
  className,
  title,
  live = false,
  interactive = false,
  inViewOnly = true,
  mood,
  hovered = false,
  listening = false,
  paused = false,
}: BotAvatarProps) {
  const image = useBotAvatarStore((s) => s.images[botId]);
  const mode = useBotAvatarStore((s) => avatarModeFor(s.modes, botId));
  const savedGhost = useBotAvatarStore((s) => s.ghosts[botId]);
  const ghostSpec = useMemo(() => savedGhost ?? ghostSpecFromId(botId), [savedGhost, botId]);
  const rootClass = cn('be-bot-avatar', paused && 'be-paused-avatar', className);
  if (image) {
    return (
      <img
        src={image}
        alt={title ?? ''}
        width={size}
        height={size}
        className={cn('shrink-0 select-none rounded-full object-cover', rootClass)}
        style={{ width: size, height: size }}
      />
    );
  }
  if (mode === 'ghost') {
    return (
      <GhostAvatar
        spec={ghostSpec}
        size={size}
        className={rootClass}
        title={title}
        mood={paused ? 'idle' : mood}
        // A paused ghost is a still, greyscale frame: never register WebGL.
        live={!paused}
        interactive={!paused && interactive}
        hovered={!paused && hovered}
      />
    );
  }
  if (!paused && (live || interactive)) {
    return (
      <LivePixelAvatar
        spec={spec}
        size={size}
        className={rootClass}
        title={title}
        mood={mood}
        interactive={interactive}
        hovered={hovered}
        listening={listening}
        inViewOnly={inViewOnly}
      />
    );
  }
  return <PixelAvatar spec={spec} size={size} className={rootClass} title={title} />;
}
