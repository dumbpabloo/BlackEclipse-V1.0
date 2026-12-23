import { describe, expect, it } from 'vitest';
import { CHAT_DRAFT_PREFIX, chatDraftKey, readChatDraft, writeChatDraft } from './draft-store';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
    key: () => null,
    get length() { return map.size; },
  } as Storage;
}

describe('chat draft store', () => {
  it('persists a draft per pane and restores it after unmount', () => {
    const storage = memoryStorage();
    writeChatDraft('dt_old', 'half-written prompt', storage);
    writeChatDraft('dt_new', 'other tab draft', storage);
    expect(readChatDraft('dt_old', storage)).toBe('half-written prompt');
    expect(readChatDraft('dt_new', storage)).toBe('other tab draft');
    expect(chatDraftKey('dt_old')).toBe(`${CHAT_DRAFT_PREFIX}dt_old`);
    expect(storage.getItem(chatDraftKey('dt_old'))).toBe('half-written prompt');
  });

  it('clears the stored draft when the composer is emptied', () => {
    const storage = memoryStorage();
    writeChatDraft('dt_a', 'text', storage);
    writeChatDraft('dt_a', '', storage);
    expect(readChatDraft('dt_a', storage)).toBe('');
    expect(storage.getItem(chatDraftKey('dt_a'))).toBeNull();
  });
});
