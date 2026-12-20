// ── Visi-grade 90Hz Sub-Stepped Spring Physics for HD Pixel Faces ────────────
// Ports the proven harmonic spring integrator from `ghost-engine/ghost-pool.ts`
// with overlapping action frequencies:
//   - Eyes lead first (snappy saccades)
//   - Head yaw/pitch/roll follows with organic settle
//   - Front hair & eyewear trail with underdamped secondary bounce
//   - Shoulders/torso anchor with grounded weight
//   - Drag rubber-band tether, escalating 3× poke, asymmetric blinks & idle fidgets

import type { GhostMood } from '../ghost-mood';
import type { PixelMotionStyle } from '../pixel-model';
import {
  PIXEL_MOOD_TARGETS,
  PIXEL_MOTION_MULTIPLIERS,
  signatureEmoteForLikeness,
  type PixelEmote,
  type PixelFxMode,
} from './pixel-mood-params';

export function sprung(
  value: number,
  speed: number,
  target: number,
  w: number,
  damping: number,
  dt: number,
): [number, number] {
  const nextSpeed = (speed + w * w * (target - value) * dt) / (1 + 2 * damping * w * dt);
  return [value + nextSpeed * dt, nextSpeed];
}

export const approach = (from: number, to: number, dt: number, rate: number) =>
  to + (from - to) * Math.exp(-dt * rate);

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface PixelParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export interface PixelRigState {
  clock: number;
  lastMood: GhostMood;
  // Core 3D pose springs
  yaw: number; yawV: number;
  pitch: number; pitchV: number;
  roll: number; rollV: number;
  lift: number; liftV: number;
  lean: number; leanV: number;
  // Secondary follow-through springs (hair & glasses trail behind head!)
  hairLagX: number; hairLagXV: number;
  hairLagY: number; hairLagYV: number;
  glassLagX: number; glassLagXV: number;
  // Face springs
  gazeX: number; gazeXV: number;
  gazeY: number; gazeYV: number;
  browL: number; browLV: number;
  browR: number; browRV: number;
  lidOpen: number;
  winkR: number;
  eyeScale: number; eyeScaleV: number;
  // Squash & wobble impulses
  pop: number; popV: number;
  wobble: number; wobbleV: number;
  hoverAmt: number;
  listeningAmt: number;
  // Drag rubber-band offset (normalized -1..1)
  dragX: number;
  dragY: number;
  // Blink & glint timers
  nextBlink: number;
  blinkUntil: number;
  doubleBlinkQueued: boolean;
  nextGlint: number;
  glintStart: number;
  // Fidget & emote timers
  nextFidget: number;
  emoteUntil: number;
  activeEmote: PixelEmote | null;
  emoteFx: PixelFxMode;
  emoteColor: string;
  // Escalating multi-poke detector
  pokeCount: number;
  lastPokeAt: number;
  dizzyUntil: number;
  // Lightweight pixel particle pool
  particles: PixelParticle[];
  nextParticleAt: number;
}

export function createPixelRigState(initialMood: GhostMood): PixelRigState {
  const clock = Math.random() * 12;
  const t = PIXEL_MOOD_TARGETS[initialMood];
  return {
    clock,
    lastMood: initialMood,
    yaw: t.yaw, yawV: 0,
    pitch: t.pitch, pitchV: 0,
    roll: t.roll, rollV: 0,
    lift: t.lift, liftV: 0,
    lean: t.lean, leanV: 0,
    hairLagX: 0, hairLagXV: 0,
    hairLagY: 0, hairLagYV: 0,
    glassLagX: 0, glassLagXV: 0,
    gazeX: t.gazeX, gazeXV: 0,
    gazeY: t.gazeY, gazeYV: 0,
    browL: t.browL, browLV: 0,
    browR: t.browR, browRV: 0,
    lidOpen: t.lidOpen,
    winkR: 0,
    eyeScale: t.eyeScale, eyeScaleV: 0,
    pop: 0, popV: 0,
    wobble: 0, wobbleV: 0,
    hoverAmt: 0,
    listeningAmt: 0,
    dragX: 0,
    dragY: 0,
    nextBlink: clock + 1.8 + Math.random() * 3.2,
    blinkUntil: -1,
    doubleBlinkQueued: false,
    nextGlint: clock + 2.4 + Math.random() * 4.0,
    glintStart: -1,
    nextFidget: clock + 10 + Math.random() * 8,
    emoteUntil: -1,
    activeEmote: null,
    emoteFx: 'none',
    emoteColor: '#facc15',
    pokeCount: 0,
    lastPokeAt: -10,
    dizzyUntil: -1,
    particles: [],
    nextParticleAt: clock + 0.5,
  };
}

export function triggerRigPoke(rig: PixelRigState): 'poke' | 'dizzy' {
  const since = rig.clock - rig.lastPokeAt;
  rig.pokeCount = since < 1.25 ? rig.pokeCount + 1 : 1;
  rig.lastPokeAt = rig.clock;
  rig.blinkUntil = rig.clock + 0.11;
  rig.nextBlink = Math.max(rig.nextBlink, rig.clock + 1.5);

  if (rig.pokeCount >= 3) {
    rig.pokeCount = 0;
    rig.dizzyUntil = rig.clock + 1.4;
    rig.popV += 11.5;
    rig.wobbleV += 8.2;
    rig.rollV += 5.5;
    rig.yawV += 6.0;
    spawnBurst(rig, '#facc15', 8, 'dizzy');
    return 'dizzy';
  }
  rig.popV -= 10.5;
  rig.wobbleV += 3.6;
  rig.pitchV += 2.2;
  spawnBurst(rig, '#ffffff', 4, 'sparkle');
  return 'poke';
}

export function triggerRigEmote(
  rig: PixelRigState,
  emote: PixelEmote,
  likenessId?: string,
): void {
  rig.activeEmote = emote;
  if (emote === 'poke') {
    triggerRigPoke(rig);
    return;
  }
  if (emote === 'glint') {
    rig.glintStart = rig.clock;
    rig.emoteUntil = rig.clock + 0.7;
    rig.popV += 3.2;
    rig.emoteFx = 'sparkle';
    rig.emoteColor = '#e0f2fe';
    spawnBurst(rig, '#e0f2fe', 4, 'sparkle');
    return;
  }
  if (emote === 'nod') {
    rig.pitchV += 6.8;
    rig.popV += 4.0;
    rig.emoteUntil = rig.clock + 0.9;
    rig.emoteFx = 'none';
    return;
  }
  if (emote === 'wink') {
    rig.winkR = 1;
    rig.rollV -= 3.0;
    rig.popV += 5.5;
    rig.emoteUntil = rig.clock + 0.75;
    rig.emoteFx = 'happy';
    rig.emoteColor = '#facc15';
    spawnBurst(rig, '#facc15', 6, 'happy');
    return;
  }
  if (emote === 'shake') {
    rig.yawV += 9.5;
    rig.wobbleV += 5.0;
    rig.emoteUntil = rig.clock + 0.85;
    rig.emoteFx = 'dizzy';
    rig.emoteColor = '#f87171';
    return;
  }
  // Signature investor emote
  const sig = signatureEmoteForLikeness(likenessId);
  rig.emoteUntil = rig.clock + 1.25;
  rig.emoteFx = sig.fx;
  rig.emoteColor = sig.accent;
  rig.popV += sig.pop;
  rig.browLV += sig.browSkew * 8;
  if (sig.nod > 0) rig.pitchV += sig.nod * 5.2;
  if (sig.wink) rig.winkR = 1;
  if (sig.glint) rig.glintStart = rig.clock;
  spawnBurst(rig, sig.accent, 8, sig.fx);
}

function spawnBurst(rig: PixelRigState, color: string, count: number, mode: PixelFxMode): void {
  for (let i = 0; i < count; i += 1) {
    if (rig.particles.length >= 16) rig.particles.shift();
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const speed = mode === 'dizzy' ? 0.55 : 0.35 + Math.random() * 0.45;
    rig.particles.push({
      x: 0.5 + Math.cos(angle) * 0.14,
      y: mode === 'sad' ? 0.25 : 0.38 + Math.sin(angle) * 0.1,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (mode === 'happy' ? 0.45 : 0.15),
      life: 0,
      maxLife: 0.75 + Math.random() * 0.45,
      size: Math.random() > 0.5 ? 3 : 2,
      color,
    });
  }
}

export interface StepRigInput {
  dt: number;
  mood: GhostMood;
  motionStyle?: PixelMotionStyle;
  hovered: boolean;
  listening: boolean;
  pointerX: number; // -1..1 relative to avatar center
  pointerY: number; // -1..1 relative to avatar center
  hasEyewear: boolean;
  likenessId?: string;
}

export function stepPixelRig(rig: PixelRigState, input: StepRigInput): void {
  const dt = clamp(input.dt, 0.001, 0.05);
  rig.clock += dt;
  const c = rig.clock;
  const mult = PIXEL_MOTION_MULTIPLIERS[input.motionStyle ?? 'lively'];
  const moodTarget = PIXEL_MOOD_TARGETS[input.mood];

  // Fire impulse kick when mood changes (Visi signature feel!).
  if (input.mood !== rig.lastMood) {
    rig.lastMood = input.mood;
    rig.popV += 7.8 * (moodTarget.popImpulse || 0.3);
    rig.wobbleV += 2.1 * (moodTarget.popImpulse || 0.2);
    if (input.mood === 'happy' && mult.particles) {
      spawnBurst(rig, '#fde047', 8, 'happy');
    }
  }

  const justHovered = input.hovered && rig.hoverAmt < 0.05;
  if (justHovered) {
    rig.popV += 4.6 * mult.springEnergy;
    rig.wobbleV += 1.4 * mult.springEnergy;
  }

  rig.hoverAmt = approach(rig.hoverAmt, input.hovered ? 1 : 0, dt, 9.5);
  rig.listeningAmt = approach(rig.listeningAmt, input.listening ? 1 : 0, dt, 7.0);

  const inEmote = c < rig.emoteUntil;
  const isDizzy = c < rig.dizzyUntil;

  // Autonomous organic idle glances (never robotic when mouse rests).
  const idleGlanceX = Math.sin(c * 0.88) * Math.tanh(2.4 * Math.sin(c * 0.44)) * 0.38 * mult.idleLife;
  const idleGlanceY = Math.cos(c * 0.65) * 0.14 * mult.idleLife;
  const idleTilt = Math.sin(c * 1.42 + 0.7) * 0.055 * mult.idleLife;
  const breathe = Math.sin(c * (1.8 + 0.9 * rig.hoverAmt)) * 0.022 * mult.idleLife;

  // Long-idle fidgets in calm/lively/expressive modes.
  if (c >= rig.nextFidget && input.mood === 'idle' && !input.hovered && mult.idleLife > 0.4) {
    rig.nextFidget = c + 10 + Math.random() * 10;
    if (input.hasEyewear && Math.random() < 0.55) {
      rig.glintStart = c;
    } else {
      rig.pitchV += 3.0 * mult.springEnergy;
    }
  }

  // Target gaze & 3D pose combining mood + cursor + drag + listening.
  const dartX = moodTarget.dart * Math.tanh(4.6 * Math.sin(c * 2.5));
  const targetGazeX = clamp(
    moodTarget.gazeX + input.pointerX * 0.85 * mult.parallax + idleGlanceX * (1 - Math.abs(input.pointerX)) + dartX * 0.55 + rig.dragX * 0.7,
    -1.2,
    1.2,
  );
  const targetGazeY = clamp(
    moodTarget.gazeY + input.pointerY * 0.75 * mult.parallax + idleGlanceY * (1 - Math.abs(input.pointerY)) + rig.listeningAmt * 0.25 + rig.dragY * 0.6,
    -1.0,
    1.0,
  );

  const dizzyShake = isDizzy ? Math.sin(c * 32) * 0.45 : 0;
  const targetYaw = clamp(
    moodTarget.yaw + input.pointerX * 0.68 * mult.parallax + rig.dragX * 0.95 + dizzyShake,
    -1.1,
    1.1,
  );
  const targetPitch = clamp(
    moodTarget.pitch + input.pointerY * 0.48 * mult.parallax + rig.dragY * 0.75 + rig.listeningAmt * 0.14,
    -0.8,
    0.8,
  );
  const targetRoll = clamp(
    moodTarget.roll + idleTilt - targetYaw * 0.12 + rig.hoverAmt * 0.055 + (isDizzy ? Math.sin(c * 22) * 0.2 : 0),
    -0.5,
    0.5,
  );
  const bounce = moodTarget.bounce * Math.abs(Math.sin(c * 5.2)) * mult.springEnergy;
  const targetLift = moodTarget.lift + breathe + 0.032 * bounce + 0.025 * rig.hoverAmt;
  const targetLean = moodTarget.lean + rig.hoverAmt * 0.065 + rig.listeningAmt * 0.035;

  const sigSkew = inEmote && rig.activeEmote === 'signature'
    ? signatureEmoteForLikeness(input.likenessId).browSkew
    : 0;
  const targetBrowL = moodTarget.browL + (rig.hoverAmt * -0.8) + sigSkew;
  const targetBrowR = moodTarget.browR + (rig.hoverAmt * -0.8);
  const targetEyeScale = isDizzy ? 1.2 : moodTarget.eyeScale;

  // 90Hz sub-stepped harmonic springs (exact Visi overlapping action feel!).
  const steps = Math.max(1, Math.ceil(dt * 90));
  const h = dt / steps;
  const baseW = (4.74 / 0.54) * (0.85 + 0.2 * mult.springEnergy);

  for (let i = 0; i < steps; i += 1) {
    // 1. Eyes lead first (1.65×)
    [rig.gazeX, rig.gazeXV] = sprung(rig.gazeX, rig.gazeXV, targetGazeX, baseW * 1.65, 0.92, h);
    [rig.gazeY, rig.gazeYV] = sprung(rig.gazeY, rig.gazeYV, targetGazeY, baseW * 1.65, 0.92, h);
    [rig.eyeScale, rig.eyeScaleV] = sprung(rig.eyeScale, rig.eyeScaleV, targetEyeScale, baseW * 1.4, 0.72, h);

    // 2. Head yaw/pitch/roll follow (1.0×, slight overshoot)
    [rig.yaw, rig.yawV] = sprung(rig.yaw, rig.yawV, targetYaw, baseW * 1.0, 0.70, h);
    [rig.pitch, rig.pitchV] = sprung(rig.pitch, rig.pitchV, targetPitch, baseW * 1.0, 0.72, h);
    [rig.roll, rig.rollV] = sprung(rig.roll, rig.rollV, targetRoll, baseW * 0.95, 0.66, h);
    [rig.lift, rig.liftV] = sprung(rig.lift, rig.liftV, targetLift, baseW * 1.05, 0.68, h);
    [rig.lean, rig.leanV] = sprung(rig.lean, rig.leanV, targetLean, baseW * 1.0, 0.74, h);

    // 3. Brows expressive spring
    [rig.browL, rig.browLV] = sprung(rig.browL, rig.browLV, targetBrowL, baseW * 1.3, 0.68, h);
    [rig.browR, rig.browRV] = sprung(rig.browR, rig.browRV, targetBrowR, baseW * 1.3, 0.68, h);

    // 4. Secondary follow-through: hair & glasses trail behind head!
    [rig.hairLagX, rig.hairLagXV] = sprung(rig.hairLagX, rig.hairLagXV, rig.yaw, baseW * 0.78, 0.46, h);
    [rig.hairLagY, rig.hairLagYV] = sprung(rig.hairLagY, rig.hairLagYV, rig.pitch, baseW * 0.78, 0.46, h);
    [rig.glassLagX, rig.glassLagXV] = sprung(rig.glassLagX, rig.glassLagXV, rig.yaw, baseW * 0.92, 0.56, h);

    // 5. Poke squash & wobble
    [rig.pop, rig.popV] = sprung(rig.pop, rig.popV, 0, Math.PI * 2 * 3.2, 0.28, h);
    [rig.wobble, rig.wobbleV] = sprung(rig.wobble, rig.wobbleV, 0, Math.PI * 2 * 2.3, 0.22, h);
  }

  // Asymmetric blink (closes fast at rate 32, opens gently at rate 11).
  if (c >= rig.nextBlink) {
    rig.blinkUntil = c + 0.11;
    if (!rig.doubleBlinkQueued && Math.random() < 0.18) {
      rig.doubleBlinkQueued = true;
      rig.nextBlink = c + 0.26;
    } else {
      rig.doubleBlinkQueued = false;
      rig.nextBlink = c + 2.6 + Math.random() * 3.8;
    }
  }
  const desiredOpen = c < rig.blinkUntil ? 0 : moodTarget.lidOpen;
  rig.lidOpen = approach(rig.lidOpen, desiredOpen, dt, desiredOpen < rig.lidOpen ? 32 : 11);
  rig.winkR = approach(rig.winkR, inEmote && (rig.activeEmote === 'wink' || (rig.activeEmote === 'signature' && signatureEmoteForLikeness(input.likenessId).wink)) ? 1 : 0, dt, 16);

  // Glasses glint scheduler.
  if (input.hasEyewear && c >= rig.nextGlint && rig.glintStart < 0) {
    rig.glintStart = c;
  }
  if (rig.glintStart >= 0 && c - rig.glintStart > 0.58) {
    rig.glintStart = -1;
    rig.nextGlint = c + 3.8 + Math.random() * 5.2;
  }

  // Update lightweight pixel particles.
  if (mult.particles) {
    const activeFx = isDizzy ? 'dizzy' : inEmote && rig.emoteFx !== 'none' ? rig.emoteFx : moodTarget.fx;
    if (activeFx !== 'none' && activeFx !== 'happy' && c >= rig.nextParticleAt) {
      rig.nextParticleAt = c + (activeFx === 'working' ? 0.24 : activeFx === 'speaking' ? 0.2 : 0.42);
      if (rig.particles.length < 12) {
        const color =
          activeFx === 'thinking' ? '#c4b5fd' :
          activeFx === 'working' ? '#38bdf8' :
          activeFx === 'speaking' ? '#5eead4' :
          activeFx === 'sad' ? '#93c5fd' :
          activeFx === 'waiting' ? '#fde047' :
          rig.emoteColor;
        rig.particles.push({
          x: activeFx === 'thinking' ? 0.78 : activeFx === 'sad' ? 0.26 + Math.random() * 0.48 : 0.22 + Math.random() * 0.56,
          y: activeFx === 'sad' ? 0.14 : activeFx === 'thinking' ? 0.24 : 0.52,
          vx: activeFx === 'thinking' ? 0.06 : activeFx === 'sad' ? 0 : (Math.random() - 0.5) * 0.22,
          vy: activeFx === 'sad' ? 0.42 : -0.28 - Math.random() * 0.22,
          life: 0,
          maxLife: activeFx === 'sad' ? 1.1 : 0.85,
          size: activeFx === 'thinking' ? 3 : 2,
          color,
        });
      }
    }
  }

  for (let i = rig.particles.length - 1; i >= 0; i -= 1) {
    const p = rig.particles[i];
    p.life += dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.life >= p.maxLife) rig.particles.splice(i, 1);
  }
}
