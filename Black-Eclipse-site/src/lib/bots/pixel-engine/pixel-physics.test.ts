import { describe, expect, it } from 'vitest';
import { DEFAULT_PIXEL_SPEC, normalizePixelSpec, pixelSpecKey } from '../pixel';
import { PIXEL_MOOD_TARGETS, signatureEmoteForLikeness } from './pixel-mood-params';
import {
  createPixelRigState,
  sprung,
  stepPixelRig,
  triggerRigEmote,
  triggerRigPoke,
} from './pixel-physics';

describe('pixel-physics 90Hz Visi-grade springs', () => {
  it('converges toward target with smooth harmonic damping', () => {
    let v = 0;
    let s = 0;
    for (let i = 0; i < 180; i += 1) {
      [v, s] = sprung(v, s, 1, 8.8, 0.7, 1 / 90);
    }
    expect(v).toBeCloseTo(1, 2);
  });

  it('tracks cursor yaw/pitch with underdamped hair follow-through lag', () => {
    const rig = createPixelRigState('idle');
    for (let i = 0; i < 8; i += 1) {
      stepPixelRig(rig, {
        dt: 1 / 60,
        mood: 'idle',
        motionStyle: 'lively',
        hovered: true,
        listening: false,
        pointerX: 0.9,
        pointerY: -0.5,
        hasEyewear: true,
      });
    }
    expect(rig.yaw).toBeGreaterThan(0.15);
    expect(rig.pitch).toBeLessThan(-0.08);
    // Secondary hair lag trails behind the leading head yaw.
    expect(Math.abs(rig.hairLagX)).toBeLessThan(Math.abs(rig.yaw));
  });

  it('triggers escalating dizzy reaction on 3 rapid pokes', () => {
    const rig = createPixelRigState('idle');
    expect(triggerRigPoke(rig)).toBe('poke');
    rig.clock += 0.2;
    expect(triggerRigPoke(rig)).toBe('poke');
    rig.clock += 0.2;
    expect(triggerRigPoke(rig)).toBe('dizzy');
    expect(rig.dizzyUntil).toBeGreaterThan(rig.clock);
    expect(rig.particles.length).toBeGreaterThan(0);
  });

  it('triggers investor signature emotes and mood targets for all moods', () => {
    expect(signatureEmoteForLikeness('charlie-munger').label).toBe('Skeptic Brow');
    expect(signatureEmoteForLikeness('warren-buffett').label).toBe('Oracle Chuckle');
    expect(signatureEmoteForLikeness('elon-musk').label).toBe('Cyber Flash');
    expect(signatureEmoteForLikeness('jim-simons').label).toBe('Quant Signal');

    const rig = createPixelRigState('idle');
    triggerRigEmote(rig, 'signature', 'charlie-munger');
    expect(rig.emoteUntil).toBeGreaterThan(rig.clock);
    expect(rig.glintStart).toBe(rig.clock);
    expect(Object.keys(PIXEL_MOOD_TARGETS)).toEqual([
      'idle', 'thinking', 'working', 'speaking', 'waiting', 'happy', 'sad',
      'skeptical', 'excited', 'smug', 'annoyed', 'celebrating',
    ]);
  });

  it('persists optional motionStyle and defaults lively cleanly', () => {
    const calm = normalizePixelSpec({ ...DEFAULT_PIXEL_SPEC, motionStyle: 'calm' });
    expect(calm.motionStyle).toBe('calm');
    expect(pixelSpecKey(calm)).not.toBe(pixelSpecKey(DEFAULT_PIXEL_SPEC));
    const lively = normalizePixelSpec({ ...DEFAULT_PIXEL_SPEC, motionStyle: 'lively' });
    expect(lively.motionStyle).toBeUndefined();
  });
});
