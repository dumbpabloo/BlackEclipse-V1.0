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

import {
  ghostSpecFromId,
  normalizeGhostSpec,
  randomGhostSpec,
  type GhostSpec,
} from './ghost';
import {
  BOT_CUSTOM_FACES_KEY,
  createCustomFace,
  normalizeCustomFaceList,
  upsertCustomFace,
  type SavedCustomFace,
} from './custom-faces';
import {
  newBotStateEnvelope,
  pullBotState,
  queueBotStatePush,
  readLocalEnvelope,
  shouldAdoptRemote,
  shouldPushLocal,
  writeLocalEnvelope,
} from './state-sync';

export type BotAvatarMode = 'pixel' | 'ghost';

export const BOT_AVATAR_KEY = 'be_bot_pixels_v1';
export const BOT_GHOST_KEY = 'be_bot_ghosts_v1';
export const BOT_AVATAR_MODE_KEY = 'be_bot_avatar_modes_v1';
/** One-time migration flag: flips pre-existing bots to Ghost as the primary face. */
export const BOT_GHOST_PRIMARY_MIGRATION_KEY = 'be_bot_ghost_primary_v1';
/** Read-only upgrade source: the pre-pixel ghost faces. */
export const BOT_AVATAR_LEGACY_KEY = 'be_bot_avatars_v1';
/** Optional uploaded photo per bot, as a data URL. Takes precedence over the pixel character. */
export const BOT_AVATAR_IMAGE_KEY = 'be_bot_avatar_images_v1';

interface BotAvatarStore {
  /** Saved characters by bot id. Absent entries fall back to the id-derived character. */
  avatars: Record<string, PixelSpec>;
  /** Saved ghost specs by bot id. Absent entries fall back to the id-derived ghost. */
  ghosts: Record<string, GhostSpec>;
  /** Chosen avatar renderer per bot id (`pixel` default, `ghost` opt-in). */
  modes: Record<string, BotAvatarMode>;
  /** Uploaded photos by bot id (data URLs). When present, shown instead of the character. */
  images: Record<string, string>;
  /** Reusable user-authored pixel faces ("My Faces"). Mirrored to BotState('faces'). */
  customFaces: SavedCustomFace[];
  hydrated: boolean;
  hydrate: () => void;
  setAvatar: (botId: string, spec: PixelSpec) => void;
  setGhost: (botId: string, spec: GhostSpec) => void;
  setMode: (botId: string, mode: BotAvatarMode) => void;
  setImage: (botId: string, dataUrl: string | null) => void;
  saveCustomFace: (name: string, spec: PixelSpec) => SavedCustomFace;
  updateCustomFace: (id: string, patch: { name?: string; spec?: PixelSpec }) => SavedCustomFace | null;
  deleteCustomFace: (id: string) => void;
  randomize: (botId: string) => PixelSpec;
  randomizeGhost: (botId: string) => GhostSpec;
  resetAvatar: (botId: string) => void;
  resetGhost: (botId: string) => void;
}

function persist(avatars: Record<string, PixelSpec>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOT_AVATAR_KEY, JSON.stringify(avatars));
  } catch {
    /* quota / private mode — in-memory only */
  }
}

function persistGhosts(ghosts: Record<string, GhostSpec>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOT_GHOST_KEY, JSON.stringify(ghosts));
  } catch {
    /* quota / private mode — in-memory only */
  }
}

function persistModes(modes: Record<string, BotAvatarMode>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BOT_AVATAR_MODE_KEY, JSON.stringify(modes));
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

/** The ghost spec for a bot: its saved customization, else a deterministic default. */
export function ghostFor(ghosts: Record<string, GhostSpec>, botId: string): GhostSpec {
  return ghosts[botId] ?? ghostSpecFromId(botId);
}

/** The avatar mode for a bot (`ghost` primary default, `pixel` opt-in). */
export function avatarModeFor(modes: Record<string, BotAvatarMode>, botId: string): BotAvatarMode {
  return modes[botId] === 'pixel' ? 'pixel' : 'ghost';
}

function persistCustomFaces(customFaces: SavedCustomFace[]) {
  const envelope = newBotStateEnvelope(customFaces);
  writeLocalEnvelope(BOT_CUSTOM_FACES_KEY, envelope);
  queueBotStatePush('faces', envelope);
}

export const useBotAvatarStore = create<BotAvatarStore>((setState, getState) => ({
  avatars: {},
  ghosts: {},
  modes: {},
  images: {},
  customFaces: [],
  hydrated: false,

  hydrate: () => {
    let avatars: Record<string, PixelSpec> = {};
    let ghosts: Record<string, GhostSpec> = {};
    let modes: Record<string, BotAvatarMode> = {};
    let images: Record<string, string> = {};
    let customFaces: SavedCustomFace[] = [];
    let localFacesUpdatedAt: string | undefined;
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
        const raw = localStorage.getItem(BOT_GHOST_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            for (const [id, value] of Object.entries(parsed)) {
              ghosts[id] = normalizeGhostSpec(value);
            }
          }
        }
      } catch {
        ghosts = {};
      }
      try {
        const migrated = localStorage.getItem(BOT_GHOST_PRIMARY_MIGRATION_KEY);
        if (!migrated) {
          // One-time migration: switch all existing bots to Ghost as the primary face.
          // Users can still switch any bot back to Pixel afterward and it will persist.
          modes = {};
          persistModes(modes);
          localStorage.setItem(BOT_GHOST_PRIMARY_MIGRATION_KEY, '1');
        } else {
          const raw = localStorage.getItem(BOT_AVATAR_MODE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object') {
              for (const [id, value] of Object.entries(parsed)) {
                if (value === 'ghost' || value === 'pixel') modes[id] = value;
              }
            }
          }
        }
      } catch {
        modes = {};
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
      try {
        const envelope = readLocalEnvelope<unknown>(BOT_CUSTOM_FACES_KEY);
        if (envelope) {
          customFaces = normalizeCustomFaceList(envelope.data);
          localFacesUpdatedAt = envelope.updatedAt;
        }
      } catch {
        customFaces = [];
      }
    }
    setState({ avatars, ghosts, modes, images, customFaces, hydrated: true });

    // Best-effort durable sync for "My Faces". Never loses local copies.
    if (typeof window !== 'undefined') {
      void pullBotState('faces').then((remote) => {
        if (!remote) {
          if (customFaces.length > 0 && localFacesUpdatedAt) {
            queueBotStatePush('faces', { version: 2, updatedAt: localFacesUpdatedAt, data: customFaces }, 0);
          }
          return;
        }
        if (shouldAdoptRemote(localFacesUpdatedAt, remote.updatedAt)) {
          try {
            const parsed = JSON.parse(remote.document) as unknown;
            const next = normalizeCustomFaceList(parsed);
            writeLocalEnvelope(BOT_CUSTOM_FACES_KEY, { version: 2, updatedAt: remote.updatedAt, data: next });
            setState({ customFaces: next });
          } catch {
            // Keep local copy on malformed remote JSON.
          }
        } else if (shouldPushLocal(localFacesUpdatedAt, remote.updatedAt)) {
          queueBotStatePush('faces', { version: 2, updatedAt: localFacesUpdatedAt!, data: customFaces }, 0);
        }
      });
    }
  },

  setAvatar: (botId, spec) => {
    const avatars = { ...getState().avatars, [botId]: normalizePixelSpec(spec) };
    persist(avatars);
    setState({ avatars });
  },

  setGhost: (botId, spec) => {
    const ghosts = { ...getState().ghosts, [botId]: normalizeGhostSpec(spec) };
    persistGhosts(ghosts);
    setState({ ghosts });
  },

  setMode: (botId, mode) => {
    const modes = { ...getState().modes, [botId]: mode };
    persistModes(modes);
    setState({ modes });
  },

  setImage: (botId, dataUrl) => {
    const images = { ...getState().images };
    if (dataUrl) images[botId] = dataUrl;
    else delete images[botId];
    persistImages(images);
    setState({ images });
  },

  saveCustomFace: (name, spec) => {
    const face = createCustomFace(name, spec);
    const customFaces = upsertCustomFace(getState().customFaces, face);
    persistCustomFaces(customFaces);
    setState({ customFaces });
    return face;
  },

  updateCustomFace: (id, patch) => {
    const existing = getState().customFaces.find((item) => item.id === id);
    if (!existing) return null;
    const next: SavedCustomFace = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 48) || existing.name } : {}),
      ...(patch.spec !== undefined ? { spec: normalizePixelSpec(patch.spec) } : {}),
      updatedAt: new Date().toISOString(),
    };
    const customFaces = upsertCustomFace(getState().customFaces, next);
    persistCustomFaces(customFaces);
    setState({ customFaces });
    return next;
  },

  deleteCustomFace: (id) => {
    const customFaces = getState().customFaces.filter((item) => item.id !== id);
    persistCustomFaces(customFaces);
    setState({ customFaces });
  },

  randomize: (botId) => {
    const spec = randomPixelSpec(createRng());
    const avatars = { ...getState().avatars, [botId]: spec };
    persist(avatars);
    setState({ avatars });
    return spec;
  },

  randomizeGhost: (botId) => {
    const spec = randomGhostSpec(createRng());
    const ghosts = { ...getState().ghosts, [botId]: spec };
    persistGhosts(ghosts);
    setState({ ghosts });
    return spec;
  },

  resetAvatar: (botId) => {
    const next = { ...getState().avatars };
    delete next[botId];
    persist(next);
    setState({ avatars: next });
  },

  resetGhost: (botId) => {
    const next = { ...getState().ghosts };
    delete next[botId];
    persistGhosts(next);
    setState({ ghosts: next });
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
