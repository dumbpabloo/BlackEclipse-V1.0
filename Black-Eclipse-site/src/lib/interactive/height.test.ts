import { describe, expect, it } from 'vitest';
import {
  INTERACTIVE_MAX_HEIGHT,
  INTERACTIVE_MIN_HEIGHT,
  clampInteractiveHeight,
  createHeightFollower,
} from './height';

describe('clampInteractiveHeight', () => {
  it('clamps to the contract range and rounds', () => {
    expect(clampInteractiveHeight(100)).toBe(INTERACTIVE_MIN_HEIGHT);
    expect(clampInteractiveHeight(9999)).toBe(INTERACTIVE_MAX_HEIGHT);
    expect(clampInteractiveHeight(420.6)).toBe(421);
    expect(clampInteractiveHeight(Number.NaN, 360)).toBe(360);
  });
});

describe('createHeightFollower', () => {
  it('passes through ordinary growth and shrinks', () => {
    const follower = createHeightFollower();
    expect(follower.next(300, 0)).toBe(300);
    expect(follower.next(500, 100)).toBe(500);
    expect(follower.next(420, 200)).toBe(420);
  });

  it('holds the taller of the last two heights after four direction flips in one second', () => {
    const follower = createHeightFollower();
    expect(follower.next(400, 0)).toBe(400);
    expect(follower.next(500, 100)).toBe(500); // up
    expect(follower.next(450, 200)).toBe(450); // down (flip 1)
    expect(follower.next(480, 300)).toBe(480); // up (flip 2)
    expect(follower.next(460, 400)).toBe(460); // down (flip 3)
    expect(follower.next(470, 500)).toBe(470); // up (flip 4) -> hold max(470,460)
    expect(follower.next(900, 10_000)).toBe(470);
    follower.reset();
    expect(follower.next(900, 10_000)).toBe(900);
  });

  it('does not count flips outside the one-second window', () => {
    const follower = createHeightFollower();
    expect(follower.next(400, 0)).toBe(400);
    expect(follower.next(500, 2_000)).toBe(500);
    expect(follower.next(450, 3_000)).toBe(450);
    expect(follower.next(480, 4_000)).toBe(480);
    expect(follower.next(460, 5_000)).toBe(460);
    // Only the last flip is inside any 1s window, so nothing is held yet.
    expect(follower.next(470, 6_000)).toBe(470);
    expect(follower.next(900, 7_000)).toBe(900);
  });

  it('clamps reported values before comparing direction', () => {
    const follower = createHeightFollower();
    expect(follower.next(10, 0)).toBe(INTERACTIVE_MIN_HEIGHT);
    expect(follower.next(50_000, 100)).toBe(INTERACTIVE_MAX_HEIGHT);
    expect(follower.next(10, 200)).toBe(INTERACTIVE_MIN_HEIGHT);
  });

  it('accepts custom bounds for MCP app frames', () => {
    const follower = createHeightFollower({ min: 80, max: 2000 });
    expect(follower.next(20, 0)).toBe(80);
    expect(follower.next(5_000, 100)).toBe(2_000);
  });
});
