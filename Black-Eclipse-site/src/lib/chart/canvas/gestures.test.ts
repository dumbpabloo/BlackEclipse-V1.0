import { describe, expect, it } from 'vitest';
import {
  FLING_MAX_VELOCITY,
  FLING_MIN_VELOCITY,
  MAX_STEP_FACTOR,
  MIN_STEP_FACTOR,
  clampVelocity,
  flingStep,
  isFling,
  normalizeWheelDelta,
  panVelocityPxPerSec,
  wheelZoomFactor,
} from './gestures';

describe('wheel normalisation', () => {
  it('converts line and page deltas to pixels', () => {
    expect(normalizeWheelDelta(3, 1)).toBe(48);
    expect(normalizeWheelDelta(1, 2)).toBe(400);
    expect(normalizeWheelDelta(100, 0)).toBe(100);
    expect(normalizeWheelDelta(Number.NaN)).toBe(0);
  });
});

describe('wheel zoom factor', () => {
  it('turns one notch into a modest zoom (positive delta = out)', () => {
    expect(wheelZoomFactor({ deltaY: 100 })).toBeCloseTo(1.1, 5);
    expect(wheelZoomFactor({ deltaY: -100 })).toBeCloseTo(0.9, 5);
  });

  it('uses the finer trackpad constant', () => {
    const wheel = wheelZoomFactor({ deltaY: 100 });
    const trackpad = wheelZoomFactor({ deltaY: 100, trackpad: true });
    expect(Math.abs(trackpad - 1)).toBeLessThan(Math.abs(wheel - 1));
    expect(wheelZoomFactor({ deltaY: 100, ctrlKey: true })).toBeCloseTo(trackpad, 8);
  });

  it('caps one event at a 10% step even for a violent delta', () => {
    expect(wheelZoomFactor({ deltaY: 1_000_000 })).toBeCloseTo(1.1, 5);
    expect(wheelZoomFactor({ deltaY: -1_000_000 })).toBeCloseTo(0.9, 5);
    expect(wheelZoomFactor({ deltaY: 1_000_000 })).toBeLessThanOrEqual(MAX_STEP_FACTOR);
    expect(wheelZoomFactor({ deltaY: -1_000_000 })).toBeGreaterThanOrEqual(MIN_STEP_FACTOR);
  });
});

describe('pan velocity', () => {
  it('measures the last window of movement', () => {
    const v = panVelocityPxPerSec([
      { t: 0, x: 0 },
      { t: 20, x: 20 },
      { t: 40, x: 40 },
      { t: 60, x: 60 },
      { t: 80, x: 80 },
      { t: 100, x: 100 },
    ]);
    expect(v).toBeCloseTo(1000, 5);
  });

  it('ignores a stale sample window and caps the ceiling', () => {
    expect(panVelocityPxPerSec([{ t: 0, x: 0 }, { t: 500, x: 5000 }])).toBe(0);
    expect(clampVelocity(1e9)).toBe(FLING_MAX_VELOCITY);
    expect(clampVelocity(-1e9)).toBe(-FLING_MAX_VELOCITY);
    expect(panVelocityPxPerSec([{ t: 0, x: 0 }])).toBe(0);
  });
});

describe('fling', () => {
  it('needs the minimum release speed', () => {
    expect(isFling(FLING_MIN_VELOCITY - 1)).toBe(false);
    expect(isFling(FLING_MIN_VELOCITY)).toBe(true);
    expect(isFling(-FLING_MIN_VELOCITY)).toBe(true);
    expect(isFling(0)).toBe(false);
  });

  it('moves less than v·dt and decays each frame', () => {
    const first = flingStep(1000, 16);
    expect(first.dx).toBeGreaterThan(0);
    expect(first.dx).toBeLessThan(16);
    expect(first.velocity).toBeLessThan(1000);

    const second = flingStep(first.velocity, 16);
    expect(second.dx).toBeLessThan(first.dx);
    expect(second.velocity).toBeLessThan(first.velocity);
  });

  it('is a no-op for zero or negative time', () => {
    expect(flingStep(1000, 0)).toEqual({ dx: 0, velocity: 1000 });
    expect(flingStep(0, 16)).toEqual({ dx: 0, velocity: 0 });
    expect(flingStep(Number.NaN, 16)).toEqual({ dx: 0, velocity: 0 });
  });
});
