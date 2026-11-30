import { describe, expect, it } from 'vitest';
import type { PriceBar } from '@/lib/chart/types';
import { buildCandleVolumeProfile } from './volume-profile';

function bar(open: number, high: number, low: number, close: number, volume: number): PriceBar {
  return { date: '2026-01-01', open, high, low, close, volume };
}

describe('candle volume profile', () => {
  const bars = [
    bar(100, 101, 99, 100.5, 100), // up
    bar(100.5, 103, 100, 102, 200), // up
    bar(102, 104, 101, 101.5, 150), // down
    bar(101.5, 102.5, 100.5, 102, 50), // up
  ];

  it('bins the visible volume and marks itself derived', () => {
    const profile = buildCandleVolumeProfile(bars, 0, 3, { step: 0.5 });
    expect(profile).not.toBeNull();
    expect(profile!.derived).toBe(true);
    expect(profile!.levels.length).toBeGreaterThan(2);
    expect(profile!.totalVolume).toBeCloseTo(500, 6);
    expect(profile!.levels.reduce((sum, level) => sum + level.total, 0)).toBeCloseTo(500, 6);
  });

  it('splits buy and sell by candle direction', () => {
    const profile = buildCandleVolumeProfile([bars[0]], 0, 0, { step: 0.5 })!;
    const buy = profile.levels.reduce((sum, level) => sum + level.buy, 0);
    const sell = profile.levels.reduce((sum, level) => sum + level.sell, 0);
    expect(buy).toBeCloseTo(100, 6);
    expect(sell).toBeCloseTo(0, 6);

    const down = buildCandleVolumeProfile([bars[2]], 0, 0, { step: 0.5 })!;
    expect(down.levels.every((level) => level.buy === 0)).toBe(true);
    expect(down.levels.reduce((sum, level) => sum + level.sell, 0)).toBeCloseTo(150, 6);
  });

  it('places the POC on the highest-volume row and bounds the value area', () => {
    const profile = buildCandleVolumeProfile(bars, 0, 3, { step: 0.5, valueAreaPercent: 70 })!;
    const maxRow = Math.max(...profile.levels.map((level) => level.total));
    const pocRow = profile.levels.find((level) => level.price === profile.poc)!;
    expect(pocRow.total).toBeCloseTo(maxRow, 9);
    expect(profile.val!).toBeLessThanOrEqual(profile.poc!);
    expect(profile.vah!).toBeGreaterThanOrEqual(profile.poc!);
    expect(profile.valueAreaVolume).toBeGreaterThanOrEqual(profile.totalVolume * 0.7 - 1e-9);
  });

  it('returns null when there is nothing to profile', () => {
    expect(buildCandleVolumeProfile([], 0, -1)).toBeNull();
    expect(buildCandleVolumeProfile([bar(100, 100, 100, 100, 0)], 0, 0)).toBeNull();
  });

  it('honours the visible window only', () => {
    const profile = buildCandleVolumeProfile(bars, 2, 3, { step: 0.5 })!;
    expect(profile.totalVolume).toBeCloseTo(200, 6);
  });
});
