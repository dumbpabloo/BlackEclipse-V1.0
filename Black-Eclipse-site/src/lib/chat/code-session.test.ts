import { describe, expect, it } from 'vitest';
import type { Message } from '@/types/chat';
import { conversationHasCode, messageHasCode } from './code-session';

function msg(partial: Partial<Message>): Message {
  return { id: 'm1', role: 'assistant', content: '', ...partial };
}

describe('conversationHasCode', () => {
  it('stays false for ordinary financial conversations', () => {
    const messages: Message[] = [
      msg({ id: 'u1', role: 'user', content: 'What is a P/E ratio?' }),
      msg({ id: 'a1', content: 'The price-to-earnings ratio compares price with earnings per share.' }),
    ];
    expect(conversationHasCode(messages)).toBe(false);
  });

  it('ignores code the user typed in a prompt', () => {
    const messages: Message[] = [
      msg({ id: 'u1', role: 'user', content: '```python\nprint(1)\n```' }),
      msg({ id: 'a1', content: 'This prints one.' }),
    ];
    expect(messageHasCode(messages[0]!)).toBe(false);
    expect(conversationHasCode(messages)).toBe(false);
  });

  it('detects agent-authored notebook cells', () => {
    const m = msg({
      notebookCells: [{
        id: 'nb_1',
        chatId: 'c1',
        source: 'x = 1',
        language: 'python',
        status: 'ok',
        outputs: {},
        artifacts: [],
        provenance: 'computed',
        createdAt: '',
        updatedAt: '',
      }],
    });
    expect(conversationHasCode([m])).toBe(true);
  });

  it('detects code file changes but not documentation edits', () => {
    expect(conversationHasCode([
      msg({ changes: [{ path: 'src/app.tsx', change: 'modified' }] }),
    ])).toBe(true);
    expect(conversationHasCode([
      msg({ changes: [{ path: 'README.md', change: 'modified' }] }),
    ])).toBe(false);
  });

  it('detects analysis results and Python code fences', () => {
    expect(conversationHasCode([msg({ analysis: { outputs: {} } })])).toBe(true);
    expect(conversationHasCode([
      msg({ content: '```python\nreturns = [0.1, 0.2]\nresult = {"mean": 0.15}\n```' }),
    ])).toBe(true);
  });

  it('detects code activities even when no file diff was reported', () => {
    expect(conversationHasCode([
      msg({
        activities: [{
          id: 'a1',
          kind: 'tool',
          name: 'analysis_run',
          label: 'Running analysis',
          status: 'completed',
        }],
      }),
    ])).toBe(true);
  });
});
