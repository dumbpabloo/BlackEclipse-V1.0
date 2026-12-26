// ── Interactive content-height fitting ──────────────────────────────────────
//
// A sandboxed widget can report its content height as it renders. A buggy (or
// hostile) widget that sizes itself from its own frame height can chase the
// frame forever and make the chat shake. This mirrors the guard used by the
// in-app visual runtime: clamp every report to the contract's range, and once
// the reported height changes direction several times inside one second, hold
// the taller of the last two values for the rest of the document's life.

export const INTERACTIVE_MIN_HEIGHT = 240;
export const INTERACTIVE_MAX_HEIGHT = 900;

export interface HeightFollowerOptions {
  readonly min?: number;
  readonly max?: number;
  readonly windowMs?: number;
  readonly flips?: number;
}

export interface HeightFollower {
  readonly next: (reported: number, now: number) => number;
  readonly reset: () => void;
}

export function clampInteractiveHeight(value: number, fallback = 420): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(INTERACTIVE_MIN_HEIGHT, Math.min(INTERACTIVE_MAX_HEIGHT, Math.round(value)));
}

export function createHeightFollower(options: HeightFollowerOptions = {}): HeightFollower {
  const min = options.min ?? INTERACTIVE_MIN_HEIGHT;
  const max = options.max ?? INTERACTIVE_MAX_HEIGHT;
  const windowMs = options.windowMs ?? 1_000;
  const flipsNeeded = options.flips ?? 4;
  let previous: number | undefined;
  let direction = 0;
  let flips: number[] = [];
  let held: number | undefined;

  const clamp = (value: number) =>
    Math.max(min, Math.min(max, Math.round(Number.isFinite(value) ? value : fallbackValue())));

  function fallbackValue() {
    return Math.max(min, Math.min(max, 420));
  }

  return {
    next(reported, now) {
      if (held !== undefined) return held;
      const height = clamp(reported);
      const next = previous === undefined ? 0 : Math.sign(height - previous);
      if (next !== 0 && next === -direction) {
        flips = [...flips.filter((at) => now - at < windowMs), now];
        if (flips.length >= flipsNeeded) held = Math.max(height, previous ?? height);
      }
      if (next !== 0) direction = next;
      previous = height;
      return held ?? height;
    },
    reset() {
      previous = undefined;
      direction = 0;
      flips = [];
      held = undefined;
    },
  };
}
