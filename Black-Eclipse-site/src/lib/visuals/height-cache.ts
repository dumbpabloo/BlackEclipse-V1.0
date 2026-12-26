/**
 * Pure width-keyed LRU height cache for published inline visuals.
 *
 * Persists measured heights in `localStorage` under `be:visual-heights:v1`
 * (max 200 entries, 500 ms debounced write, flushed on `pagehide`) so
 * reopening a thread paints visuals at their exact height with zero layout shift.
 */

export const VISUAL_HEIGHT_MIN = 80;
export const VISUAL_HEIGHT_MAX = 20_000;
export const VISUAL_HEIGHT_CACHE_KEY = 'be:visual-heights:v1';
export const VISUAL_HEIGHT_CACHE_MAX_ENTRIES = 200;

export interface VisualHeightSample {
  width: number;
  height: number;
}

export function clampVisualHeight(value: number, fallback = 420): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(VISUAL_HEIGHT_MIN, Math.min(VISUAL_HEIGHT_MAX, Math.round(value)));
}

/** Pick the height measured at the nearest width, or interpolate between neighbors. */
export function nearestVisualHeight(
  samples: readonly VisualHeightSample[] | undefined,
  width: number,
  fallback: number,
): number {
  if (!samples || samples.length === 0 || !Number.isFinite(width)) {
    return clampVisualHeight(fallback);
  }
  const sorted = [...samples]
    .filter((s) => Number.isFinite(s.width) && Number.isFinite(s.height))
    .sort((a, b) => a.width - b.width);
  if (sorted.length === 0) return clampVisualHeight(fallback);
  if (width <= sorted[0].width) return clampVisualHeight(sorted[0].height);
  if (width >= sorted[sorted.length - 1].width) {
    return clampVisualHeight(sorted[sorted.length - 1].height);
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (width >= a.width && width <= b.width) {
      const span = b.width - a.width;
      if (span <= 0) return clampVisualHeight(a.height);
      const t = (width - a.width) / span;
      return clampVisualHeight(a.height + (b.height - a.height) * t);
    }
  }
  return clampVisualHeight(fallback);
}

interface CacheEntry {
  samples: VisualHeightSample[];
  updatedAt: number;
}

type CacheMap = Record<string, CacheEntry>;

let memoryCache: CacheMap | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pagehideBound = false;

function readStorage(): CacheMap {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(VISUAL_HEIGHT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as CacheMap) : {};
  } catch {
    return {};
  }
}

function ensureLoaded(): CacheMap {
  if (memoryCache === null) memoryCache = readStorage();
  if (!pagehideBound && typeof window !== 'undefined') {
    pagehideBound = true;
    window.addEventListener('pagehide', flushVisualHeightCache);
  }
  return memoryCache;
}

function prune(map: CacheMap): CacheMap {
  const keys = Object.keys(map);
  if (keys.length <= VISUAL_HEIGHT_CACHE_MAX_ENTRIES) return map;
  keys.sort((a, b) => (map[a]?.updatedAt ?? 0) - (map[b]?.updatedAt ?? 0));
  const drop = keys.length - VISUAL_HEIGHT_CACHE_MAX_ENTRIES;
  for (let i = 0; i < drop; i++) delete map[keys[i]];
  return map;
}

export function flushVisualHeightCache(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!memoryCache || typeof window === 'undefined' || !window.localStorage) return;
  try {
    prune(memoryCache);
    window.localStorage.setItem(VISUAL_HEIGHT_CACHE_KEY, JSON.stringify(memoryCache));
  } catch {
    /* storage quota or private mode */
  }
}

export function getCachedVisualHeight(
  id: string,
  width: number,
  fallbackSamples?: readonly VisualHeightSample[],
  fallback = 420,
): number {
  const map = ensureLoaded();
  const cached = map[id]?.samples;
  if (cached && cached.length > 0) {
    return nearestVisualHeight(cached, width, fallback);
  }
  return nearestVisualHeight(fallbackSamples, width, fallback);
}

export function recordCachedVisualHeight(
  id: string,
  width: number,
  height: number,
  now = Date.now(),
): void {
  if (!id || !Number.isFinite(width) || !Number.isFinite(height)) return;
  const roundedW = Math.round(Math.max(120, Math.min(4000, width)));
  const clampedH = clampVisualHeight(height);
  const map = ensureLoaded();
  const existing = map[id]?.samples ?? [];
  const next = existing.filter((s) => Math.abs(s.width - roundedW) >= 12);
  next.push({ width: roundedW, height: clampedH });
  next.sort((a, b) => a.width - b.width);
  map[id] = { samples: next.slice(0, 12), updatedAt: now };
  prune(map);

  if (flushTimer === null && typeof setTimeout === 'function') {
    flushTimer = setTimeout(flushVisualHeightCache, 500);
  }
}

/** Test helper to reset in-memory cache state. */
export function resetVisualHeightCacheForTests(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  memoryCache = null;
}
