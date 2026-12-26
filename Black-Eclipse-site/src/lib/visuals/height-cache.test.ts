import { beforeEach, describe, expect, it } from 'vitest';
import {
  VISUAL_HEIGHT_MAX,
  VISUAL_HEIGHT_MIN,
  clampVisualHeight,
  getCachedVisualHeight,
  nearestVisualHeight,
  recordCachedVisualHeight,
  resetVisualHeightCacheForTests,
} from './height-cache';

describe('visual height cache', () => {
  beforeEach(() => {
    resetVisualHeightCacheForTests();
  });

  it('clamps heights to [80, 20000]', () => {
    expect(clampVisualHeight(10)).toBe(VISUAL_HEIGHT_MIN);
    expect(clampVisualHeight(50_000)).toBe(VISUAL_HEIGHT_MAX);
    expect(clampVisualHeight(Number.NaN, 500)).toBe(500);
  });

  it('interpolates between nearest measured widths', () => {
    const samples = [
      { width: 320, height: 800 },
      { width: 720, height: 400 },
      { width: 1000, height: 300 },
    ];
    expect(nearestVisualHeight(samples, 200, 420)).toBe(800);
    expect(nearestVisualHeight(samples, 520, 420)).toBe(600);
    expect(nearestVisualHeight(samples, 1200, 420)).toBe(300);
  });

  it('recalls recorded heights by id and width', () => {
    recordCachedVisualHeight('vis_1', 728, 540, 1000);
    expect(getCachedVisualHeight('vis_1', 728, undefined, 420)).toBe(540);
  });
});
