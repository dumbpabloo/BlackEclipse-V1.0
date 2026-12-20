// ── GroupAvatar ─────────────────────────────────────────────────────────────
// A room's identity picture. Unlike a bot, a group is not a person: when no
// uploaded photo exists it renders a compact stack of its members' real
// portraits (custom characters and uploaded photos included) with a "+N" badge
// and a small people marker. Empty rooms, or surfaces too small for faces, fall
// back to a deterministic group glyph. An uploaded group photo always wins.
//
// The overlapping-stack geometry lives in `lib/bots/group-avatar.ts` so it can
// be tested without a DOM; this file is presentation only.

'use client';

import { cn } from '@/lib/utils';
import { UsersThree } from '@/lib/icons';
import { GhostAvatar } from './ghost-avatar';
import { PixelAvatar } from './pixel-avatar';
import { LivePixelAvatar } from './live-pixel-avatar';
import { avatarFor, avatarModeFor, ghostFor, useBotAvatarStore } from '@/lib/bots/avatar-store';
import type { GhostMood } from '@/lib/bots/ghost-mood';
import {
  groupAvatarLayout,
  groupAvatarPrefersGlyph,
  groupHue,
} from '@/lib/bots/group-avatar';

export interface GroupAvatarProps {
  /** Stable group id; seeds the glyph tint. */
  groupId: string;
  /** Room name, used for the accessible label. */
  name: string;
  /** Member bot ids, in roster order. */
  memberIds: readonly string[];
  /** Uploaded group photo (data URL); takes precedence over the stack. */
  image?: string;
  /** Rendered diameter in pixels. Defaults to 40. */
  size?: number;
  /** Optional per-member expression for the room header's live stack. */
  moods?: Record<string, GhostMood>;
  className?: string;
  /** Override the accessible label (defaults to `name`). */
  title?: string;
}

export function GroupAvatar({
  groupId,
  name,
  memberIds,
  image,
  size = 40,
  moods,
  className,
  title,
}: GroupAvatarProps) {
  const avatars = useBotAvatarStore((s) => s.avatars);
  const ghosts = useBotAvatarStore((s) => s.ghosts);
  const modes = useBotAvatarStore((s) => s.modes);
  const images = useBotAvatarStore((s) => s.images);
  const label = title ?? name;

  if (image) {
    return (
      <img
        src={image}
        alt={label}
        title={label}
        className={cn('shrink-0 rounded-full object-cover', className)}
        style={{ width: size, height: size }}
      />
    );
  }

  const hue = groupHue(groupId);
  const tint = {
    background: `hsl(${hue} 44% 38% / 0.32)`,
    border: `hsl(${hue} 55% 55% / 0.38)`,
    foreground: `hsl(${hue} 70% 78%)`,
  };

  if (groupAvatarPrefersGlyph(size, memberIds.length)) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full border',
          className,
        )}
        style={{
          width: size,
          height: size,
          background: tint.background,
          borderColor: tint.border,
          color: tint.foreground,
        }}
      >
        <UsersThree size={Math.round(size * 0.52)} weight="duotone" />
      </span>
    );
  }

  const layout = groupAvatarLayout(size, memberIds.length);
  const badge = Math.max(13, Math.round(size * 0.36));
  const badgeIcon = Math.max(8, Math.round(badge * 0.58));
  const shown = memberIds.slice(0, layout.shown);

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn('relative inline-flex shrink-0 items-center', className)}
      style={{ width: layout.width, height: size }}
    >
      {shown.map((id, index) => {
        const photo = images[id];
        const mood = moods?.[id];
        const spec = avatarFor(avatars, id);
        const isGhost = avatarModeFor(modes, id) === 'ghost';
        return (
          <span
            key={id}
            className="relative inline-flex items-center justify-center overflow-hidden rounded-full border ring-2 ring-background"
            style={{
              width: layout.avatarSize,
              height: layout.avatarSize,
              marginLeft: index === 0 ? 0 : -layout.overlap,
              zIndex: shown.length - index,
              background: tint.background,
              borderColor: tint.border,
            }}
          >
            {photo ? (
              <img src={photo} alt="" className="h-full w-full object-cover" />
            ) : isGhost ? (
              <GhostAvatar spec={ghostFor(ghosts, id)} size={layout.avatarSize} mood={mood ?? 'idle'} crop="head" />
            ) : mood ? (
              <LivePixelAvatar spec={spec} size={layout.avatarSize} mood={mood} crop="head" />
            ) : (
              <PixelAvatar spec={spec} size={layout.avatarSize} crop="head" />
            )}
          </span>
        );
      })}
      <span
        className="absolute -bottom-0.5 -right-0.5 inline-flex items-center justify-center rounded-full border border-border/70 bg-background font-semibold text-muted-foreground shadow-sm"
        style={{
          width: badge,
          height: badge,
          zIndex: shown.length + 1,
          color: layout.extra > 0 ? undefined : tint.foreground,
          fontSize: Math.max(8, Math.round(badge * 0.46)),
        }}
        aria-hidden
      >
        {layout.extra > 0
          ? `+${layout.extra}`
          : <UsersThree size={badgeIcon} weight="fill" />}
      </span>
    </span>
  );
}
