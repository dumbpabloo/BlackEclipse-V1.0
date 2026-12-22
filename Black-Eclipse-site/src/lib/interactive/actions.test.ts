import { describe, expect, it } from 'vitest';
import { INTERACTIVE_ASK_MAX_CHARS, parseInteractiveAction } from './actions';

describe('interactive widget host actions', () => {
  it('accepts only the allowlisted ask action with a non-empty bounded prompt', () => {
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'ask', prompt: '  explain this  ' }))
      .toEqual({ action: 'ask', prompt: 'explain this' });
    const long = parseInteractiveAction({
      type: 'eclipse:action',
      action: 'ask',
      prompt: 'x'.repeat(INTERACTIVE_ASK_MAX_CHARS + 50),
    });
    expect(long?.prompt).toHaveLength(INTERACTIVE_ASK_MAX_CHARS);
  });

  it('rejects unknown actions, non-strings, empty prompts and other message types', () => {
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'trade' })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:action', action: 'ask', prompt: '   ' })).toBeNull();
    expect(parseInteractiveAction({ type: 'eclipse:resize', action: 'ask', prompt: 'hi' })).toBeNull();
    expect(parseInteractiveAction(null)).toBeNull();
  });
});
