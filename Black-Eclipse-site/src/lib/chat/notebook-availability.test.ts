import { beforeEach, describe, expect, it } from 'vitest';
import { markNotebookEnabled, useNotebookAvailability } from './notebook-availability';

beforeEach(() => {
  useNotebookAvailability.setState({ forced: {} });
});

describe('notebook availability opt-in', () => {
  it('marks a conversation enabled only once', () => {
    markNotebookEnabled('chat-a');
    markNotebookEnabled('chat-a');
    markNotebookEnabled('chat-b');
    expect(useNotebookAvailability.getState().forced).toEqual({ 'chat-a': true, 'chat-b': true });
  });

  it('ignores empty chat ids', () => {
    markNotebookEnabled(null);
    markNotebookEnabled(undefined);
    markNotebookEnabled('');
    expect(useNotebookAvailability.getState().forced).toEqual({});
  });
});
