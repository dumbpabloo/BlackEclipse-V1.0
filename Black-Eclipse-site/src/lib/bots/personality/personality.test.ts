import { describe, expect, it } from 'vitest';
import {
  PERSONALITY_ARCHETYPES,
  cloneArchetypePersonality,
  compilePersonalityBlock,
  extractStanceTag,
  investorPersonalityFor,
  personalityBadges,
  pickQuip,
} from './index';
import { PIXEL_INVESTOR_PRESETS } from '../pixel-investors';

describe('bot personality system', () => {
  it('defines 10 distinct built-in archetypes', () => {
    expect(PERSONALITY_ARCHETYPES).toHaveLength(10);
    const ids = new Set(PERSONALITY_ARCHETYPES.map((a) => a.id));
    expect(ids.size).toBe(10);
  });

  it('provides a personality binding for all 30 famous investors', () => {
    expect(PIXEL_INVESTOR_PRESETS.length).toBe(30);
    for (const preset of PIXEL_INVESTOR_PRESETS) {
      const p = investorPersonalityFor(preset.id);
      expect(p, `missing personality for ${preset.id}`).not.toBeNull();
      expect(p?.investorPresetId).toBe(preset.id);
      expect(p?.voice.greetings.length).toBeGreaterThan(0);
      expect(p?.voice.quips.poke.length).toBeGreaterThan(0);
    }
  });

  it('compiles distinct prompts with honesty anchor', () => {
    const contrarian = compilePersonalityBlock(cloneArchetypePersonality('dry-contrarian'));
    const optimist = compilePersonalityBlock(cloneArchetypePersonality('visionary-optimist'));
    expect(contrarian).toContain('Challenge the premise first');
    expect(optimist).toContain('Look constructively for asymmetric upside');
    expect(contrarian).toContain('UNAVAILABLE');
    expect(optimist).toContain('UNAVAILABLE');
    expect(contrarian).not.toBe(optimist);
  });

  it('extracts and strips [STANCE: ...] footers cleanly', () => {
    const res = extractStanceTag('Valuation is stretched.\n[STANCE: BEARISH | CONVICTION: 77 | MOOD: skeptical]');
    expect(res.text).toBe('Valuation is stretched.');
    expect(res.stance).toEqual({ stance: 'BEARISH', conviction: 77, mood: 'skeptical' });
  });

  it('picks non-repeating quips and builds compact badges', () => {
    const pool = ['a', 'b'];
    expect(pickQuip(pool, 'a')).toBe('b');
    const badges = personalityBadges(cloneArchetypePersonality('floor-trader'));
    expect(badges.length).toBeGreaterThan(0);
    expect(badges.length).toBeLessThanOrEqual(3);
  });
});
