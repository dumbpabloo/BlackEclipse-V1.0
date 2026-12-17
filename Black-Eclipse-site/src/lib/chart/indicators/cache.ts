// Indicator result cache keyed by
//   (definitionHash, settingsHash, symbol, timeframe, lastClosedBarTime).
//
// A hit reuses the IndicatorResult without re-running calculate(). The entry
// also stores a small data signature (bar count / first time / last bar values)
// so open-bar ticks and prepended history still recompute under the same key.

import type { IndicatorResult, PriceBar } from '@/lib/chart/types';
import { getIndicator } from './registry';

export function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const definitionHashes = new Map<string, string>();

/** Stable hash of an indicator definition (id, inputs and calculate source). */
export function definitionHash(id: string): string {
  const cached = definitionHashes.get(id);
  if (cached) return cached;
  const def = getIndicator(id);
  const basis = def
    ? [
        def.id, def.name, def.category,
        JSON.stringify(def.inputs.map((input) => ({
          key: input.key, type: input.type, default: input.default, min: input.min,
          max: input.max, step: input.step,
        }))),
        def.calculate.toString(),
      ].join('|')
    : `missing:${id}`;
  const hash = hashString(basis);
  definitionHashes.set(id, hash);
  return hash;
}

function stableValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((key) => `${key}:${stableValue(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Order-independent hash of an indicator's settings object. */
export function settingsHash(settings: Record<string, unknown> | undefined | null): string {
  return hashString(stableValue(settings ?? {}));
}

export function barTimeMs(bar: PriceBar | undefined, index = 0): number {
  if (!bar) return 0;
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (bar.date) {
    const parsed = Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return index;
}

/** Time of the last CLOSED bar; the final bar in the array is the open bar. */
export function lastClosedBarTime(bars: readonly PriceBar[]): number {
  if (bars.length === 0) return 0;
  const closedIndex = bars.length > 1 ? bars.length - 2 : 0;
  return barTimeMs(bars[closedIndex], closedIndex);
}

export interface IndicatorCacheStats {
  hits: number;
  misses: number;
  recomputes: number;
  evictions: number;
}

interface CacheEntry {
  result: IndicatorResult;
  signature: string;
  lastUsed: number;
}

export interface IndicatorCacheLookup {
  definitionId: string;
  settings?: Record<string, number | string | boolean>;
  symbol: string;
  timeframe: string;
  bars: readonly PriceBar[];
  /** Explicit closed-bar timestamp override (incremental closed-history cache). */
  closedBarTime?: number;
}

function dataSignature(bars: readonly PriceBar[]): string {
  const n = bars.length;
  if (n === 0) return '0';
  const first = bars[0];
  const last = bars[n - 1];
  return [
    n,
    barTimeMs(first, 0),
    barTimeMs(last, n - 1),
    last.open ?? '', last.high ?? '', last.low ?? '', last.close ?? '', last.volume ?? '',
  ].join(':');
}

export class IndicatorCache {
  private entries = new Map<string, CacheEntry>();
  private clock = 0;
  private readonly maxEntries: number;
  readonly stats: IndicatorCacheStats = { hits: 0, misses: 0, recomputes: 0, evictions: 0 };

  constructor(maxEntries = 96) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  /** The cache key required by the plan: definition|settings|symbol|timeframe|lastClosedBarTime. */
  key(lookup: IndicatorCacheLookup): string {
    return [
      definitionHash(lookup.definitionId),
      settingsHash(lookup.settings),
      lookup.symbol || '',
      lookup.timeframe || '',
      String(lookup.closedBarTime ?? lastClosedBarTime(lookup.bars)),
    ].join('|');
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.clock = 0;
    this.stats.hits = 0;
    this.stats.misses = 0;
    this.stats.recomputes = 0;
    this.stats.evictions = 0;
  }

  /** Compute through the cache; a hit returns the exact prior result object. */
  getOrCompute(
    lookup: IndicatorCacheLookup,
    compute: () => IndicatorResult | null
  ): IndicatorResult | null {
    const key = this.key(lookup);
    const signature = dataSignature(lookup.bars);
    const existing = this.entries.get(key);
    if (existing && existing.signature === signature) {
      existing.lastUsed = ++this.clock;
      this.stats.hits += 1;
      return existing.result;
    }
    if (existing) {
      // Same coarse key but new tick/prepended bars: recompute and replace.
      this.stats.recomputes += 1;
    } else {
      this.stats.misses += 1;
      this.stats.recomputes += 1;
    }
    const result = compute();
    if (!result) {
      this.entries.delete(key);
      return null;
    }
    this.entries.set(key, { result, signature, lastUsed: ++this.clock });
    if (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestUsed = Infinity;
      for (const [entryKey, entry] of this.entries) {
        if (entry.lastUsed < oldestUsed) {
          oldestUsed = entry.lastUsed;
          oldestKey = entryKey;
        }
      }
      if (oldestKey) {
        this.entries.delete(oldestKey);
        this.stats.evictions += 1;
      }
    }
    return result;
  }
}

export const indicatorCache = new IndicatorCache();
