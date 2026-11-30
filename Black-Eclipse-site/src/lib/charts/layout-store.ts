// ── Charts layout persistence ────────────────────────────────────────────────
// Two tiers, the theme-store pattern: a per-origin localStorage cache so the
// page paints instantly, and the server copy (JDdS `SystemConfig`) as the
// source of truth across devices. Corrupt cache data is never overwritten —
// the reader falls back and leaves the stored bytes alone.

import { normalizeChartsLayout, type ChartsLayout } from './layout';

export const CHARTS_LAYOUT_STORAGE_KEY = 'be_charts_layout_v1';
export const CHARTS_LAYOUT_ENDPOINT = '/api/charts/layout';

export interface ChartsLayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CachedLayout {
  layout: ChartsLayout | null;
  /** True when stored data existed but could not be parsed/normalized. */
  corrupt: boolean;
}

function browserStorage(): ChartsLayoutStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* private mode / storage disabled */
  }
  return null;
}

export function readCachedLayout(storage = browserStorage()): CachedLayout {
  if (!storage) return { layout: null, corrupt: false };
  let raw: string | null = null;
  try {
    raw = storage.getItem(CHARTS_LAYOUT_STORAGE_KEY);
  } catch {
    return { layout: null, corrupt: false };
  }
  if (!raw) return { layout: null, corrupt: false };
  try {
    return { layout: normalizeChartsLayout(JSON.parse(raw)), corrupt: false };
  } catch {
    // Leave the payload in place for a future reader; only report it.
    return { layout: null, corrupt: true };
  }
}

export function writeCachedLayout(layout: ChartsLayout, storage = browserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(CHARTS_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* quota — best effort */
  }
}

export function clearCachedLayout(storage = browserStorage()): void {
  try {
    storage?.removeItem(CHARTS_LAYOUT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** GET the server copy. Any failure is `null` — the cache still works. */
export async function fetchServerLayout(): Promise<ChartsLayout | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch(CHARTS_LAYOUT_ENDPOINT, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { layout?: unknown };
    return body.layout == null ? null : normalizeChartsLayout(body.layout);
  } catch {
    return null;
  }
}

/** PUT the server copy. Best effort; `false` means the cache is the only copy. */
export async function saveServerLayout(layout: ChartsLayout): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  try {
    const res = await fetch(CHARTS_LAYOUT_ENDPOINT, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ layout }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
