import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATTACHMENT_PROMPT,
  MAX_QUEUED_PROMPTS,
  draftTextForQueue,
  enqueuePrompt,
  moveQueued,
  promoteQueued,
  removeQueued,
  updateQueued,
  type QueuedPrompt,
} from './message-queue';

let seq = 0;
const id = () => `id-${++seq}`;
const make = (texts: string[]): QueuedPrompt[] =>
  texts.map((text) => ({ id: id(), text, createdAt: 1 }));

describe('message queue (pure list rules)', () => {
  it('trims and appends a prompt, ignoring empty text', () => {
    const empty: QueuedPrompt[] = [];
    expect(enqueuePrompt(empty, '   ', id)).toBe(empty);
    const next = enqueuePrompt(empty, '  research NVDA  ', id);
    expect(next).toHaveLength(1);
    expect(next[0].text).toBe('research NVDA');
  });

  it('scopes a prompt to the conversation that queued it', () => {
    const next = enqueuePrompt([], 'follow up', id, 1, undefined, 'chat_a');
    expect(next[0].chatId).toBe('chat_a');
    // A prompt with no explicit chat remains unscoped (legacy callers).
    expect(enqueuePrompt([], 'plain', id)[0].chatId).toBeUndefined();
  });

  it('rejects prompts past the cap without mutating the list', () => {
    const full = make(Array.from({ length: MAX_QUEUED_PROMPTS }, (_, i) => `p${i}`));
    expect(enqueuePrompt(full, 'one more', id)).toBe(full);
  });

  it('removes by id and keeps the original reference when nothing matches', () => {
    const items = make(['a', 'b']);
    expect(removeQueued(items, 'missing')).toBe(items);
    expect(removeQueued(items, items[0].id).map((i) => i.text)).toEqual(['b']);
  });

  it('edits in place and removes an item when the edit is empty', () => {
    const items = make(['a', 'b']);
    const edited = updateQueued(items, items[1].id, '  b2 ');
    expect(edited.map((i) => i.text)).toEqual(['a', 'b2']);
    expect(updateQueued(items, items[0].id, '   ')).toHaveLength(1);
    expect(updateQueued(items, items[0].id, 'a')).toBe(items);
  });

  it('moves items up/down and treats edges as no-ops', () => {
    const items = make(['a', 'b', 'c']);
    expect(moveQueued(items, items[2].id, 'up').map((i) => i.text)).toEqual(['a', 'c', 'b']);
    expect(moveQueued(items, items[0].id, 'down').map((i) => i.text)).toEqual(['b', 'a', 'c']);
    expect(moveQueued(items, items[0].id, 'up')).toBe(items);
    expect(moveQueued(items, items[2].id, 'down')).toBe(items);
  });

  it('promotes an item to the front for "run this next"', () => {
    const items = make(['a', 'b', 'c']);
    expect(promoteQueued(items, items[2].id).map((i) => i.text)).toEqual(['c', 'a', 'b']);
    expect(promoteQueued(items, items[0].id)).toBe(items);
  });

  it('builds a real draft text from quote/attachments when nothing was typed', () => {
    const quote = { text: 'quoted', messageId: 'm1', role: 'assistant' as const };
    expect(draftTextForQueue('  typed  ')).toBe('typed');
    expect(draftTextForQueue('', { quote: null })).toBe('');
    expect(draftTextForQueue('', { quote })).toBe('Explain the quoted passage.');
    expect(draftTextForQueue('', { attachmentCount: 2 })).toBe(DEFAULT_ATTACHMENT_PROMPT);
  });

  it('records the attachment count so the queue row can show it', () => {
    const next = enqueuePrompt([], 'read these', id, 1, undefined, 'chat_a', 3);
    expect(next[0]).toMatchObject({ text: 'read these', chatId: 'chat_a', attachmentCount: 3 });
    // Zero stays omitted so legacy items keep their exact shape.
    expect(enqueuePrompt([], 'plain', id)[0].attachmentCount).toBeUndefined();
  });
});
