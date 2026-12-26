import { describe, expect, it } from 'vitest';
import {
  INTERACTIVE_ASK_MAX_CHARS,
  INTERACTIVE_URL_MAX_CHARS,
  parseInteractiveAction,
  parseInteractiveUrl,
} from './actions';

describe('interactive widget host actions', () => {
  it('accepts only the allowlisted ask action with a non-empty bounded prompt', () => {
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'ask', prompt: '  explain this  ' }))
      .toEqual({ action: 'ask', prompt: 'explain this' });
    const long = parseInteractiveAction({
      type: 'eclipse:action',
      action: 'ask',
      prompt: 'x'.repeat(INTERACTIVE_ASK_MAX_CHARS + 50),
    });
    expect(long?.action).toBe('ask');
    if (long?.action !== 'ask') throw new Error('expected ask action');
    expect(long.prompt).toHaveLength(INTERACTIVE_ASK_MAX_CHARS);
  });

  it('accepts an allowlisted open-link action for http(s) URLs only', () => {
    expect(
      parseInteractiveAction({
        type: 'eclipse:action',
        action: 'open-link',
        url: ' https://example.com/report?q=1 ',
      }),
    ).toEqual({ action: 'open-link', url: 'https://example.com/report?q=1' });
    expect(
      parseInteractiveAction({ type: 'eclipse:action', action: 'open-link', url: 'http://localhost:3000/' }),
    ).toEqual({ action: 'open-link', url: 'http://localhost:3000/' });

    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'file:///etc/passwd',
      'mailto:a@b.c',
      'blob:https://example.com/x',
      'https://user:pass@example.com/',
      'https://example.com/' + 'x'.repeat(INTERACTIVE_URL_MAX_CHARS),
      '',
      '   ',
    ]) {
      expect(parseInteractiveUrl(bad)).toBeNull();
      expect(parseInteractiveAction({ type: 'eclipse:action', action: 'open-link', url: bad })).toBeNull();
    }
  });

  it('rejects unknown actions, non-strings, empty prompts and other message types', () => {
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'trade' })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'ask', prompt: '   ' })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'ask', prompt: 12 })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'open-link', url: 12 })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:resize', action: 'ask', prompt: 'hi' })).toBeNull();
    expect(parseInteractiveAction(null)).toBeNull();
  });
});
