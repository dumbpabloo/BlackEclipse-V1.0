// ── Ghost attention & 3-tier cascading springs ───────────────────────────────
// Direct, pure-math port of `visi`'s CAT temperament & attention physics:
//   - Cursor velocity raises `interest` (0..1); stillness decays it softly.
//   - 3-tier cascading damped springs: eyes (5 Hz) lead, 3D head yaw/pitch
//     (2.4 Hz) follows, draped skirt body (1.3 Hz) trails.
//   - Idle micro-life: gentle sleepy drift after ~18s of no cursor movement,
//     plus a cute wake-up perk when the cursor moves again.
// No React, no DOM.

export interface SpringSpec {
  hz: number;
  damping: number;
  gain?: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

/** CAT temperament — locks on quickly, leads moving pointers slightly. */
export const GHOST_TEMPERAMENT = {
  notice: 8.5,
  bore: 0.75,
  rest: 0.42,
  lead: 0.065,
  focusRate: 20,
  eyes: { hz: 5.0, damping: 0.92 } as SpringSpec,
  head: { hz: 2.4, damping: 0.85, gain: 1.0 } as SpringSpec,
  body: { hz: 1.3, damping: 0.88, gain: 0.48 } as SpringSpec,
  tilt: 0.14,
  leanIn: 0.12,
  sleepAfterSec: 18,
} as const;

export interface GhostMind {
  seen: Vec2 | null;
  drift: Vec2;
  interest: number;
  focus: Vec2;
  head: Vec2;
  headV: Vec2;
  gaze: Vec2;
  gazeV: Vec2;
  body: Vec2;
  bodyV: Vec2;
  tilt: number;
  idleSince: number;
  sleepy: number; // 0 awake, 1 cozy sleepy
}

export function createGhostMind(): GhostMind {
  return {
    seen: null,
    drift: { x: 0, y: 0 },
    interest: 0,
    focus: { x: 0, y: 0 },
    head: { x: 0, y: 0 },
    headV: { x: 0, y: 0 },
    gaze: { x: 0, y: 0 },
    gazeV: { x: 0, y: 0 },
    body: { x: 0, y: 0 },
    bodyV: { x: 0, y: 0 },
    tilt: 0,
    idleSince: 0,
    sleepy: 0,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const approach = (from: number, to: number, dt: number, rate: number) =>
  to + (from - to) * Math.exp(-dt * rate);

function stepSpring(
  value: number,
  speed: number,
  target: number,
  spec: SpringSpec,
  dt: number,
): [number, number] {
  const w = 2 * Math.PI * spec.hz;
  const nextSpeed = (speed + w * w * (target - value) * dt) / (1 + 2 * spec.damping * w * dt);
  return [value + nextSpeed * dt, nextSpeed];
}

/** Advance attention & 3-tier cascading springs by `dt` seconds. */
export function stepGhostMind(
  mind: GhostMind,
  seen: Vec2 | null,
  dt: number,
  followPointer: boolean,
): boolean {
  if (dt <= 0) return false;
  const t = GHOST_TEMPERAMENT;
  const activeSeen = followPointer ? seen : null;

  const moved =
    activeSeen && mind.seen
      ? { x: (activeSeen.x - mind.seen.x) / dt, y: (activeSeen.y - mind.seen.y) / dt }
      : { x: 0, y: 0 };
  mind.drift.x = approach(mind.drift.x, moved.x, dt, 16);
  mind.drift.y = approach(mind.drift.y, moved.y, dt, 16);
  mind.seen = activeSeen ? { ...activeSeen } : null;

  const speed = Math.min(Math.hypot(mind.drift.x, mind.drift.y), 3);
  const wokeUp = mind.sleepy > 0.35 && speed > 0.25;

  if (speed > 0.08) {
    mind.idleSince = 0;
  } else {
    mind.idleSince += dt;
  }
  const wantSleep = mind.idleSince > t.sleepAfterSec ? 1 : 0;
  mind.sleepy = approach(mind.sleepy, wantSleep, dt, wantSleep > mind.sleepy ? 0.45 : 5.0);

  const floor = activeSeen ? t.rest : 0;
  mind.interest += (t.notice * speed * (1 - mind.interest) - t.bore * (mind.interest - floor)) * dt;
  mind.interest = clamp(mind.interest, 0, 1);

  const held = clamp(mind.interest / 0.28, 0, 1);
  const want = activeSeen
    ? {
        x: (activeSeen.x + mind.drift.x * t.lead) * held,
        y: (activeSeen.y + mind.drift.y * t.lead) * held,
      }
    : { x: 0, y: 0 };
  const rate = t.focusRate * (0.25 + mind.interest);
  mind.focus.x = approach(mind.focus.x, clamp(want.x, -1.1, 1.1), dt, rate);
  mind.focus.y = approach(mind.focus.y, clamp(want.y, -1.1, 1.1), dt, rate);

  const steps = Math.max(1, Math.ceil(dt * 90));
  const h = dt / steps;
  for (let i = 0; i < steps; i += 1) {
    [mind.head.x, mind.headV.x] = stepSpring(mind.head.x, mind.headV.x, mind.focus.x * (t.head.gain ?? 1), t.head, h);
    [mind.head.y, mind.headV.y] = stepSpring(mind.head.y, mind.headV.y, mind.focus.y * (t.head.gain ?? 1), t.head, h);

    [mind.body.x, mind.bodyV.x] = stepSpring(mind.body.x, mind.bodyV.x, mind.focus.x * (t.body.gain ?? 0.48), t.body, h);
    [mind.body.y, mind.bodyV.y] = stepSpring(mind.body.y, mind.bodyV.y, mind.focus.y * (t.body.gain ?? 0.48), t.body, h);

    const lookX = clamp((mind.focus.x - mind.head.x) * 2.2, -1, 1);
    const lookY = clamp((mind.focus.y - mind.head.y) * 2.2, -1, 1);
    [mind.gaze.x, mind.gazeV.x] = stepSpring(mind.gaze.x, mind.gazeV.x, lookX, t.eyes, h);
    [mind.gaze.y, mind.gazeV.y] = stepSpring(mind.gaze.y, mind.gazeV.y, lookY, t.eyes, h);
  }

  mind.tilt = approach(mind.tilt, t.tilt * mind.interest * clamp(mind.focus.x * 2.6, -1, 1), dt, 3.2);
  return wokeUp;
}
