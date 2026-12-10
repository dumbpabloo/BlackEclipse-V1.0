import { describe, expect, it } from 'vitest';
import {
  groupAvatarLayout,
  groupAvatarPrefersGlyph,
  groupHue,
} from './group-avatar';

describe('groupAvatarLayout', () => {
  it('never overflows the target tile width', () => {
    for (const size of [20, 24, 28, 30, 40, 48, 56, 64]) {
      for (const total of [1, 2, 3, 5, 8]) {
        const layout = groupAvatarLayout(size, total);
        expect(layout.width, `size ${size} total ${total}`).toBeLessThanOrEqual(size);
        expect(layout.shown).toBeGreaterThan(0);
        expect(layout.shown).toBeLessThanOrEqual(total);
      }
    }
  });

  it('adds the remaining members to the +N badge instead of the row', () => {
    expect(groupAvatarLayout(28, 5)).toMatchObject({ shown: 2, extra: 3 });
    expect(groupAvatarLayout(64, 5)).toMatchObject({ shown: 3, extra: 2 });
    expect(groupAvatarLayout(48, 2)).toMatchObject({ shown: 2, extra: 0 });
  });

  it('shows a single portrait when a room has one member, with no badge count', () => {
    const layout = groupAvatarLayout(28, 1);
    expect(layout).toMatchObject({ shown: 1, extra: 0, avatarSize: 28 });
  });

  it('returns an empty layout for a room with no members', () => {
    expect(groupAvatarLayout(48, 0)).toEqual({
      shown: 0, extra: 0, avatarSize: 0, overlap: 0, width: 0,
    });
  });
});

describe('groupAvatarPrefersGlyph', () => {
  it('uses the glyph for empty rooms and surfaces too small for faces', () => {
    expect(groupAvatarPrefersGlyph(64, 0)).toBe(true);
    expect(groupAvatarPrefersGlyph(16, 4)).toBe(true);
    expect(groupAvatarPrefersGlyph(20, 4)).toBe(false);
    expect(groupAvatarPrefersGlyph(48, 4)).toBe(false);
  });
});

describe('groupHue', () => {
  it('is deterministic and inside the hue circle', () => {
    for (const id of ['room-a', 'room-b', 'grp_123', '']) {
      const hue = groupHue(id);
      expect(hue).toBe(groupHue(id));
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
    }
  });

  it('gives different rooms different tints', () => {
    expect(groupHue('research-desk')).not.toBe(groupHue('risk-committee'));
  });
});
