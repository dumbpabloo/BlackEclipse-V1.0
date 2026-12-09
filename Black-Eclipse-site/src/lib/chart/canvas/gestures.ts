// ── Canvas chart: gesture maths ──────────────────────────────────────────────
// Pure helpers for wheel zoom and inertial panning. The engine owns the canvas
// and timers; this module owns the numbers so they can be tested without a DOM.
//
// Constants follow the reference terminal: a wheel notch is a ~10% zoom, a
// trackpad is finer, one step never exceeds 20x or 0.05x, and a fling decays
// with friction 12 and stops under 18 px/s.

export const WHEEL_ZOOM_PER_PIXEL = 0.001;
export const TRACKPAD_ZOOM_PER_PIXEL = 0.0002;
export const MAX_STEP_FACTOR = 20;
export const MIN_STEP_FACTOR = 0.05;
export const FLING_FRICTION = 12;
export const FLING_MIN_VELOCITY = 18;
export const FLING_MAX_VELOCITY = 3000;
export const FLING_SAMPLE_MS = 100;

export interface PanSample {
  /** performance.now() timestamp. */
  t: number;
  /** Pointer x in client px. */
  x: number;
}

/**
 * Normalise a wheel delta to pixels. Line/page modes are multiplied to the
 * equivalent of a pixel delta so one physical notch behaves the same.
 */
export function normalizeWheelDelta(delta: number, deltaMode = 0): number {
  if (!Number.isFinite(delta)) return 0;
  const multiplier = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
  return delta * multiplier;
}

/**
 * Multiplicative zoom factor for one wheel event. Positive delta means
 * zooming out. `trackpad` uses the finer constant; `ctrlKey` (pinch on a
 * trackpad) is treated as a trackpad gesture.
 */
export function wheelZoomFactor(input: {
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  trackpad?: boolean;
}): number {
  const pixels = normalizeWheelDelta(input.deltaY, input.deltaMode ?? 0);
  const perPixel = (input.trackpad ?? input.ctrlKey) ? TRACKPAD_ZOOM_PER_PIXEL : WHEEL_ZOOM_PER_PIXEL;
  const step = Math.max(-0.1, Math.min(0.1, pixels * perPixel));
  // Positive delta = wheel down = zoom out.
  const factor = 1 + step;
  return Math.min(MAX_STEP_FACTOR, Math.max(MIN_STEP_FACTOR, factor));
}

/** Pointer velocity in px/s from the most recent samples inside the window. */
export function panVelocityPxPerSec(
  samples: readonly PanSample[],
  windowMs = FLING_SAMPLE_MS
): number {
  if (samples.length < 2) return 0;
  const newest = samples[samples.length - 1];
  let oldest = samples[0];
  for (let i = samples.length - 1; i >= 0; i--) {
    if (newest.t - samples[i].t > windowMs) break;
    oldest = samples[i];
  }
  const dt = newest.t - oldest.t;
  if (!(dt > 0)) return 0;
  return clampVelocity(((newest.x - oldest.x) / dt) * 1000);
}

export function clampVelocity(velocity: number): number {
  if (!Number.isFinite(velocity)) return 0;
  return Math.max(-FLING_MAX_VELOCITY, Math.min(FLING_MAX_VELOCITY, velocity));
}

/**
 * Advance a fling by `elapsedMs`: returns the pixels moved this frame and the
 * decayed velocity. Velocity decays exponentially (v * e^(-friction·t)).
 */
export function flingStep(
  velocityPxPerSec: number,
  elapsedMs: number,
  friction = FLING_FRICTION
): { dx: number; velocity: number } {
  if (!Number.isFinite(velocityPxPerSec) || velocityPxPerSec === 0) {
    return { dx: 0, velocity: 0 };
  }
  const seconds = Math.max(0, elapsedMs) / 1000;
  const decay = Math.exp(-Math.max(0, friction) * seconds);
  // Integrate the decaying velocity over the frame (not just v·dt at the end).
  const dx = seconds > 0 ? (velocityPxPerSec * (1 - decay)) / Math.max(0, friction) : 0;
  return { dx, velocity: velocityPxPerSec * decay };
}

/** Whether a release is fast enough to keep gliding. */
export function isFling(velocityPxPerSec: number, min = FLING_MIN_VELOCITY): boolean {
  return Math.abs(velocityPxPerSec) >= min;
}
