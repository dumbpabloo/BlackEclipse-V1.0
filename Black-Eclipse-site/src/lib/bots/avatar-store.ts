// ── Bot avatar store ────────────────────────────────────────────────────────
// Persists each bot's pixel character on the client, keyed by bot id. This is
// presentation-layer identity (how a bot looks), so it follows the repo's
// client-side persistence convention for appearance settings — the same
// approach as `lib/sidebar/store.ts` (hydrate on mount, write on change).
//
// A bot with no saved character gets a deterministic one derived from its id, so
// it looks the same on every device before the user customizes it. The old ghost
// document is read once and mapped into the pixel model, so existing bots keep
// their body/accent colours instead of resetting.

'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import {
  createRng,
  normalizePixelSpec,
  pixelSpecFromId,
  pixelSpecFromLegacy,
  randomPixelSpec,
  type PixelSpec,
} from './pixel';

export const BOT_AVATAR_KEY = 'be_bot_pixels_v1';
/** Read-only upgrade source: the pre-pixel ghost faces. */
export const BOT_AVATAR_LEGACY_KEY = 'be_bot_avatars_v1';
/** Optional uploaded photo per bot, as a data URL. Takes precedence over the pixel character. */
export const BOT_AVATAR_IMAGE_KEY = 'be_bot_avatar_images_v1';

interface BotAvatarStore {
  /** Saved characters by bot id. Absent entries fall back to the id-derived character. */
  avatars: Record<string, PixelSpec>;
  /** Uploaded photos by bot id (data URLs). When present, shown instead of the character. */
  images: Record<string, string>;
  hydrated: boolean;
  hydrate: () => void;
  setAvatar: (botId: string, spec: PixelSpec) => void;
  setImage: (botId: string, dataUrl: string | null) => void;
  randomize: (botId: string) => PixelSpec;
  resetAvatar: (botId: string) => void;
}

function persist(avatars: Record<string, PixelSpec>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOT_AVATAR_KEY, JSON.stringify(avatars));
  } catch {
    /* quota / private mode — in-memory only */
  }
}

function persistImages(images: Record<string, string>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOT_AVATAR_IMAGE_KEY, JSON.stringify(images));
  } catch {
    /* quota / private mode — in-memory only */
  }
}

/** The character for a bot: its saved customization, else a deterministic default. */
export function avatarFor(avatars: Record<string, PixelSpec>, botId: string): PixelSpec {
  return avatars[botId] ?? pixelSpecFromId(botId);
}

export const useBotAvatarStore = create<BotAvatarStore>((setState, getState) => ({
  avatars: {},
  images: {},
  hydrated: false,

  hydrate: () => {
    let avatars: Record<string, PixelSpec> = {};
    let images: Record<string, string> = {};
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(BOT_AVATAR_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            for (const [id, value] of Object.entries(parsed)) {
              avatars[id] = normalizePixelSpec(value);
            }
          }
        } else {
          // One-way upgrade from the ghost document. A failed read is simply
          // "no saved face" — the deterministic character still renders.
          const legacyRaw = localStorage.getItem(BOT_AVATAR_LEGACY_KEY);
          if (legacyRaw) {
            const legacy = JSON.parse(legacyRaw) as Record<string, unknown>;
            if (legacy && typeof legacy === 'object') {
              for (const [id, value] of Object.entries(legacy)) {
                avatars[id] = pixelSpecFromLegacy(value);
              }
              persist(avatars);
            }
          }
        }
      } catch {
        avatars = {};
      }
      try {
        const raw = localStorage.getItem(BOT_AVATAR_IMAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            for (const [id, value] of Object.entries(parsed)) {
              if (typeof value === 'string' && value.startsWith('data:')) images[id] = value;
            }
          }
        }
      } catch {
        images = {};
      }
    }
    setState({ avatars, images, hydrated: true });
  },

  setAvatar: (botId, spec) => {
    const avatars = { ...getState().avatars, [botId]: normalizePixelSpec(spec) };
    persist(avatars);
    setState({ avatars });
  },

  setImage: (botId, dataUrl) => {
    const images = { ...getState().images };
    if (dataUrl) images[botId] = dataUrl;
    else delete images[botId];
    persistImages(images);
    setState({ images });
  },

  randomize: (botId) => {
    const spec = randomPixelSpec(createRng());
    const avatars = { ...getState().avatars, [botId]: spec };
    persist(avatars);
    setState({ avatars });
    return spec;
  },

  resetAvatar: (botId) => {
    const next = { ...getState().avatars };
    delete next[botId];
    persist(next);
    setState({ avatars: next });
  },
}));

/** Hydrate bot characters from localStorage once, on the client. */
export function useHydrateBotAvatars() {
  const hydrate = useBotAvatarStore((s) => s.hydrate);
  const hydrated = useBotAvatarStore((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) hydrate();
  }, [hydrated, hydrate]);
}
