import { describe, expect, it } from 'vitest';
import { createAccentState, stepGhostAccents, triggerGhostAccent } from './ghost-accents';
import { createGhostMind, stepGhostMind } from './ghost-attention';
import { padBlend } from './mood-params';

describe('padBlend', () => {
  it('returns neutral defaults at origin', () => {
    const p = padBlend(0, 0, 0);
    expect(p.eyeSize).toBeCloseTo(1.0);
    expect(p.flowMul).toBeCloseTo(1.0);
    expect(p.bounce).toBeCloseTo(0);
  });

  it('produces energetic smiling output when delighted', () => {
    const p = padBlend(1, 1, 1);
    expect(p.eyeSize).toBeGreaterThan(1.1);
    expect(p.flowMul).toBeGreaterThan(1.4);
    expect(p.bounce).toBeGreaterThan(0.4);
  });

  it('produces sleepy drooping output when deflated', () => {
    const p = padBlend(-1, -1, -1);
    expect(p.lidTop).toBeLessThan(0.6);
    expect(p.flowMul).toBeLessThan(0.6);
  });
});

describe('ghost attention 3-tier springs', () => {
  it('raises interest on pointer movement and decays toward rest', () => {
    const mind = createGhostMind();
    stepGhostMind(mind, { x: 0.1, y: 0 }, 0.05, true);
    stepGhostMind(mind, { x: 0.6, y: 0.3 }, 0.05, true);
    expect(mind.interest).toBeGreaterThan(0.1);
    expect(Number.isFinite(mind.head.x)).toBe(true);
    expect(Number.isFinite(mind.body.x)).toBe(true);
    expect(Number.isFinite(mind.gaze.x)).toBe(true);
  });

  it('drifts sleepy after long inactivity and wakes on movement', () => {
    const mind = createGhostMind();
    for (let i = 0; i < 40; i += 1) {
      stepGhostMind(mind, null, 0.6, true);
    }
    expect(mind.sleepy).toBeGreaterThan(0.4);
    stepGhostMind(mind, { x: 0.1, y: 0 }, 0.05, true);
    const woke = stepGhostMind(mind, { x: 0.9, y: 0.2 }, 0.05, true);
    expect(woke).toBe(true);
  });
});

describe('ghost accents & follow-through', () => {
  it('plays multi-beat gestures and clears after duration', () => {
    const state = createAccentState();
    triggerGhostAccent(state, 'spin');
    const mid = stepGhostAccents(state, 0.3, 1.0, false, 0, 0);
    expect(mid.yaw).toBeGreaterThan(0.5);
    expect(mid.sparkle).toBeGreaterThan(0);
    stepGhostAccents(state, 1.2, 2.2, false, 0, 0);
    expect(state.active).toBeNull();
  });

  it('adds 3-layer speech cadence when speaking', () => {
    const state = createAccentState();
    const out = stepGhostAccents(state, 0.1, 0.5, true, 0, 0);
    expect(out.speechFlow).toBeGreaterThanOrEqual(0);
    expect(state.phrasePhase).toBeGreaterThan(0);
  });
});
