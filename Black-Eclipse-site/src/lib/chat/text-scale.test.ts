import { describe, expect, it } from 'vitest';
import {
  CHAT_TEXT_SCALE_MAX,
  CHAT_TEXT_SCALE_MIN,
  DEFAULT_CHAT_TEXT_SCALE,
  clampChatTextScale,
  normalizeChatTextScale,
  resolveChatZoomChord,
  stepChatTextScale,
} from './text-scale';

describe('chat text scale stepping', () => {
  it('steps up and down on the 5% grid', () => {
    expect(stepChatTextScale(1, 'in')).toBe(1.05);
    expect(stepChatTextScale(1.05, 'out')).toBe(1);
    expect(stepChatTextScale(1.5, 'in')).toBe(CHAT_TEXT_SCALE_MAX);
    expect(stepChatTextScale(0.9, 'out')).toBe(CHAT_TEXT_SCALE_MIN);
  });

  it('resets to 100%', () => {
    expect(stepChatTextScale(1.4, 'reset')).toBe(DEFAULT_CHAT_TEXT_SCALE);
  });

  it('clamps and snaps garbage input to the step grid', () => {
    expect(clampChatTextScale(5)).toBe(CHAT_TEXT_SCALE_MAX);
    expect(clampChatTextScale(0)).toBe(CHAT_TEXT_SCALE_MIN);
    expect(clampChatTextScale(Number.NaN)).toBe(DEFAULT_CHAT_TEXT_SCALE);
    expect(clampChatTextScale(1.07)).toBeCloseTo(1.05, 5);
  });

  it('normalises stored values and old shapes', () => {
    expect(normalizeChatTextScale({ scale: 1.2 })).toBe(1.2);
    expect(normalizeChatTextScale(0.5)).toBe(CHAT_TEXT_SCALE_MIN);
    expect(normalizeChatTextScale(null)).toBe(DEFAULT_CHAT_TEXT_SCALE);
  });
});

describe('resolveChatZoomChord', () => {
  it('maps Ctrl/Cmd + plus/minus/0 onto chat text actions', () => {
    expect(resolveChatZoomChord({ key: '=', ctrlKey: true })).toBe('in');
    expect(resolveChatZoomChord({ key: '+', ctrlKey: true })).toBe('in');
    expect(resolveChatZoomChord({ key: '=', metaKey: true })).toBe('in');
    expect(resolveChatZoomChord({ key: 'Add', code: 'NumpadAdd', ctrlKey: true })).toBe('in');
    expect(resolveChatZoomChord({ key: '-', ctrlKey: true })).toBe('out');
    expect(resolveChatZoomChord({ key: '_', ctrlKey: true })).toBe('out');
    expect(resolveChatZoomChord({ key: 'Subtract', code: 'NumpadSubtract', ctrlKey: true })).toBe('out');
    expect(resolveChatZoomChord({ key: '0', ctrlKey: true })).toBe('reset');
  });

  it('ignores unmodified keys and AltGr combinations', () => {
    expect(resolveChatZoomChord({ key: '=' })).toBeNull();
    expect(resolveChatZoomChord({ key: '=', ctrlKey: true, altKey: true })).toBeNull();
    expect(resolveChatZoomChord({ key: 'a', ctrlKey: true })).toBeNull();
  });
});
