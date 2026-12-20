// ── Saved custom faces ───────────────────────────────────────────────────────
// Pure contract & helpers for user-authored reusable pixel faces ("My Faces").
// Kept separate from `avatar-store.ts` so validation and CRUD stay testable
// without React or browser APIs.

import { normalizePixelSpec, type PixelSpec } from './pixel';

export const BOT_CUSTOM_FACES_KEY = 'be_bot_custom_faces_v1';
export const MAX_CUSTOM_FACES = 60;

export interface SavedCustomFace {
  id: string;
  name: string;
  spec: PixelSpec;
  createdAt: string;
  updatedAt: string;
}

export function normalizeCustomFace(raw: unknown): SavedCustomFace | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<SavedCustomFace>;
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  const name = typeof item.name === 'string' && item.name.trim()
    ? item.name.trim().slice(0, 48)
    : 'Custom Face';
  const now = new Date().toISOString();
  const createdAt = typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
    ? item.createdAt
    : now;
  const updatedAt = typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt))
    ? item.updatedAt
    : createdAt;
  return {
    id: item.id.trim(),
    name,
    spec: normalizePixelSpec(item.spec),
    createdAt,
    updatedAt,
  };
}

export function normalizeCustomFaceList(raw: unknown): SavedCustomFace[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedCustomFace[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const face = normalizeCustomFace(item);
    if (!face || seen.has(face.id)) continue;
    seen.add(face.id);
    out.push(face);
    if (out.length >= MAX_CUSTOM_FACES) break;
  }
  return out;
}

export function createCustomFace(name: string, spec: PixelSpec, now = new Date()): SavedCustomFace {
  const iso = now.toISOString();
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    id: `face_${Date.now().toString(36)}_${suffix}`,
    name: name.trim().slice(0, 48) || 'Custom Face',
    spec: normalizePixelSpec(spec),
    createdAt: iso,
    updatedAt: iso,
  };
}

export function upsertCustomFace(
  list: ReadonlyArray<SavedCustomFace>,
  face: SavedCustomFace,
): SavedCustomFace[] {
  const idx = list.findIndex((item) => item.id === face.id);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = face;
    return next;
  }
  return [face, ...list].slice(0, MAX_CUSTOM_FACES);
}
