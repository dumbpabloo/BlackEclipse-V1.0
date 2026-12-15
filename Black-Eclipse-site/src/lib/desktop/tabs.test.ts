import { describe, expect, it } from 'vitest';
import {
  appendBrowserTab,
  appendTab,
  createTab,
  cycleTab,
  desktopTabCommand,
  launchSessionFor,
  moveTab,
  moveTabBy,
  moveTabToEdge,
  newChatNeedsFreshTab,
  parseStoredTabs,
  removeTab,
  setTabBrowser,
  setTabConversation,
  setTabMode,
  setTabPage,
  tabAtPosition,
  type DesktopTab,
} from './tabs';
import type { AppTab } from '@/lib/app-tabs';

const tab = (id: string, page: AppTab = 'chat'): DesktopTab => ({ id, page });

function key(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  } as KeyboardEvent;
}

describe('desktop tabs', () => {
  it('appends tab instances, including duplicate pages', () => {
    const first = appendTab([], 'chat');
    const second = appendTab(first.tabs, 'chat');
    expect(second.tabs.map((item) => item.page)).toEqual(['chat', 'chat']);
    expect(new Set(second.tabs.map((item) => item.id)).size).toBe(2);
  });

  it('creates a tab with a stable id when given one', () => {
    expect(createTab('home', 'boot')).toEqual({ id: 'boot', page: 'home' });
  });

  it('forks a new tab when a new chat would replace a running session', () => {
    const busy: DesktopTab = { id: 'a', page: 'chat', conversationId: 'chat-live' };
    expect(newChatNeedsFreshTab(busy, ['chat-live'])).toBe(true);
    // An idle conversation may be replaced in place.
    expect(newChatNeedsFreshTab(busy, [])).toBe(false);
    // A fresh, unbound tab is already the new session.
    expect(newChatNeedsFreshTab({ id: 'b', page: 'chat', conversationId: null }, ['chat-live'])).toBe(false);
  });

  it('a launch restores only an explicitly bound chat, never the newest one', () => {
    // Bound tab: restore that exact conversation.
    expect(launchSessionFor({ id: 'a', page: 'chat', conversationId: 'chat-old' })).toEqual({
      kind: 'chat',
      conversationId: 'chat-old',
    });
    // A tab that was on its own fresh chat must stay fresh — this is the bug
    // where a new app session showed the previous transcript.
    expect(launchSessionFor({ id: 'b', page: 'chat', conversationId: null })).toEqual({ kind: 'fresh' });
    // Legacy rows and non-chat pages leave the (blank) launch alone.
    expect(launchSessionFor({ id: 'c', page: 'chat' })).toEqual({ kind: 'live' });
    expect(launchSessionFor({ id: 'd', page: 'home' })).toEqual({ kind: 'live' });
    expect(launchSessionFor(undefined)).toEqual({ kind: 'live' });
  });

  it('closing a background tab keeps the active one', () => {
    expect(removeTab([tab('a'), tab('b', 'home'), tab('c', 'news')], 'b', 'c')).toEqual({
      tabs: [tab('a'), tab('c', 'news')],
      activeId: 'c',
    });
  });

  it('closing the active tab activates its neighbour', () => {
    expect(removeTab([tab('a'), tab('b', 'home'), tab('c', 'news')], 'b', 'b')).toEqual({
      tabs: [tab('a'), tab('c', 'news')],
      activeId: 'c',
    });
  });

  it('closing the right-most active tab falls back to the new last tab', () => {
    expect(removeTab([tab('a'), tab('b', 'home')], 'b', 'b')).toEqual({
      tabs: [tab('a')],
      activeId: 'a',
    });
  });

  it('never closes the last tab', () => {
    const tabs = [tab('a')];
    const result = removeTab(tabs, 'a', 'a');
    expect(result.tabs).toBe(tabs);
    expect(result.activeId).toBe('a');
  });

  it('reorders a dragged tab into the target slot', () => {
    const tabs = [tab('a'), tab('b', 'home'), tab('c', 'news')];
    expect(moveTab(tabs, 'c', 'a').map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(moveTab(tabs, 'a', 'c').map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('ignores unknown or no-op reorders', () => {
    const tabs = [tab('a'), tab('b', 'home')];
    expect(moveTab(tabs, 'a', 'a')).toBe(tabs);
    expect(moveTab(tabs, 'missing', 'b')).toBe(tabs);
  });

  it('moves a tab one slot at a time and stops at the edges', () => {
    const tabs = [tab('a'), tab('b', 'home'), tab('c', 'news')];
    expect(moveTabBy(tabs, 'b', -1).map((item) => item.id)).toEqual(['b', 'a', 'c']);
    expect(moveTabBy(tabs, 'b', 1).map((item) => item.id)).toEqual(['a', 'c', 'b']);
    expect(moveTabBy(tabs, 'a', -1)).toBe(tabs);
    expect(moveTabBy(tabs, 'c', 1)).toBe(tabs);
    expect(moveTabBy(tabs, 'missing', 1)).toBe(tabs);
  });

  it('moves a tab to the first or last slot', () => {
    const tabs = [tab('a'), tab('b', 'home'), tab('c', 'news')];
    expect(moveTabToEdge(tabs, 'c', 'first').map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(moveTabToEdge(tabs, 'a', 'last').map((item) => item.id)).toEqual(['b', 'c', 'a']);
    expect(moveTabToEdge(tabs, 'a', 'first')).toBe(tabs);
  });

  it('maps the tab management chords', () => {
    expect(desktopTabCommand(key({ key: 'n', ctrlKey: true }))).toEqual({ type: 'new-agent-tab' });
    expect(desktopTabCommand(key({ key: 'n', ctrlKey: true, altKey: true }))).toEqual({ type: 'new-agent-tab' });
    expect(desktopTabCommand(key({ key: 't', metaKey: true }))).toEqual({ type: 'new-tab' });
    expect(desktopTabCommand(key({ key: 'w', ctrlKey: true }))).toEqual({ type: 'close' });
    expect(desktopTabCommand(key({ key: 'Tab', ctrlKey: true }))).toEqual({ type: 'next' });
    expect(desktopTabCommand(key({ key: 'Tab', ctrlKey: true, shiftKey: true }))).toEqual({ type: 'previous' });
    expect(desktopTabCommand(key({ key: 'PageDown', ctrlKey: true }))).toEqual({ type: 'next' });
    expect(desktopTabCommand(key({ key: '3', ctrlKey: true }))).toEqual({ type: 'select', index: 2 });
    expect(desktopTabCommand(key({ key: '9', ctrlKey: true }))).toEqual({ type: 'select', index: 8 });
    expect(desktopTabCommand(key({ key: 'n', ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(desktopTabCommand(key({ key: 'n' }))).toBeNull();
  });

  it('resolves positional and cycling targets', () => {
    const tabs = [tab('a'), tab('b', 'home'), tab('c', 'news')];
    expect(tabAtPosition(tabs, 1)?.id).toBe('b');
    expect(tabAtPosition(tabs, 8)?.id).toBe('c');
    expect(tabAtPosition([], 0)).toBeUndefined();
    expect(cycleTab(tabs, 'a', 1)?.id).toBe('b');
    expect(cycleTab(tabs, 'c', 1)?.id).toBe('a');
    expect(cycleTab(tabs, 'a', -1)?.id).toBe('c');
    expect(cycleTab(tabs, 'missing', 1)).toBeUndefined();
    expect(cycleTab([tab('a')], 'a', 1)).toBeUndefined();
  });

  it('moves the active tab when its page changes', () => {
    const tabs = [tab('a'), tab('b', 'home')];
    expect(setTabPage(tabs, 'a', 'portfolio')).toEqual([
      tab('a', 'portfolio'),
      tab('b', 'home'),
    ]);
    expect(setTabPage(tabs, 'a', 'chat')).toBe(tabs);
    expect(setTabPage(tabs, 'missing', 'chart')).toBe(tabs);
  });

  it('records and restores a per-tab sidebar mode', () => {
    const tabs = [tab('a'), tab('b', 'dashboard')];
    const tagged = setTabMode(tabs, 'a', 'bots');
    expect(tagged[0]).toEqual({ id: 'a', page: 'chat', mode: 'bots' });
    expect(tagged[1]).toEqual(tab('b', 'dashboard'));
    expect(setTabMode(tagged, 'a', 'bots')).toBe(tagged);
    expect(setTabMode(tagged, 'a', 'terminal')[0].mode).toBe('terminal');
    expect(setTabMode(tabs, 'missing', 'bots')).toBe(tabs);
  });

  it('records and restores the chat session a tab is showing', () => {
    const tabs = [tab('a'), tab('b', 'home')];
    const bound = setTabConversation(tabs, 'a', 'chat_1');
    expect(bound[0]).toEqual({ id: 'a', page: 'chat', conversationId: 'chat_1' });
    expect(bound[1]).toEqual(tab('b', 'home'));
    expect(setTabConversation(bound, 'a', 'chat_1')).toBe(bound);
    // `null` is a meaningful value: this tab holds an explicit fresh chat.
    expect(setTabConversation(bound, 'a', null)[0].conversationId).toBeNull();
    expect(setTabConversation(bound, 'missing', 'chat_2')).toBe(bound);
  });

  it('appends a fresh-chat binding without touching existing tabs', () => {
    const tabs = [tab('a'), tab('b', 'home')];
    const added = appendTab(tabs, 'chat', undefined, null);
    expect(added.tabs).toHaveLength(3);
    expect(added.tab.page).toBe('chat');
    expect(added.tab.conversationId).toBeNull();
    expect(added.tabs.slice(0, 2)).toEqual(tabs);
  });

  it('appends a browser tab with its saved address and restores it', () => {
    const added = appendBrowserTab([tab('a')], 'https://example.com/', 'terminal');
    expect(added.tab.page).toBe('browser');
    expect(added.tab.browserUrl).toBe('https://example.com/');
    expect(added.tab.mode).toBe('terminal');
    const stored = JSON.stringify(added.tabs);
    expect(parseStoredTabs(stored)).toEqual(added.tabs);
  });

  it('updates a browser tab address/title without touching other tabs', () => {
    const tabs = appendBrowserTab([tab('a')], 'https://example.com/').tabs;
    const id = tabs[1].id;
    const updated = setTabBrowser(tabs, id, { url: 'https://example.org/', title: 'Example' });
    expect(updated[0]).toEqual(tab('a'));
    expect(updated[1].browserUrl).toBe('https://example.org/');
    expect(updated[1].browserTitle).toBe('Example');
    expect(setTabBrowser(tabs, 'missing', { url: 'https://x.test/' })).toBe(tabs);
  });

  it('drops malformed browser fields from storage', () => {
    const parsed = parseStoredTabs(
      '[{"id":"b","page":"browser","browserUrl":42,"browserTitle":null}]',
    );
    expect(parsed).toEqual([{ id: 'b', page: 'browser' }]);
  });

  it('round-trips tab sessions through storage and drops malformed ones', () => {
    const stored =
      '[{"id":"a","page":"chat","conversationId":"chat_1"},' +
      '{"id":"b","page":"chat","conversationId":null},' +
      '{"id":"c","page":"chat","conversationId":42}]';
    expect(parseStoredTabs(stored)).toEqual([
      { id: 'a', page: 'chat', conversationId: 'chat_1' },
      { id: 'b', page: 'chat', conversationId: null },
      // A malformed binding is dropped, not guessed: the tab adopts the live chat.
      { id: 'c', page: 'chat' },
    ]);
  });

  it('round-trips tab modes through storage and drops malformed ones', () => {
    const stored = '[{"id":"a","page":"chat","mode":"bots"},{"id":"b","page":"dashboard","mode":"nope"}]';
    expect(parseStoredTabs(stored)).toEqual([
      { id: 'a', page: 'chat', mode: 'bots' },
      { id: 'b', page: 'dashboard' },
    ]);
  });

  it('parses current tabs and migrates the legacy page-only list', () => {
    expect(parseStoredTabs('[{"id":"a","page":"chat"},{"id":"b","page":"home"}]')).toEqual([
      tab('a'),
      tab('b', 'home'),
    ]);
    const migrated = parseStoredTabs('["chat","home"]');
    expect(migrated.map((item) => item.page)).toEqual(['chat', 'home']);
    expect(migrated.every((item) => item.id.length > 0)).toBe(true);
  });

  it('drops unknown or malformed stored tabs', () => {
    expect(parseStoredTabs('[{"id":"a","page":"not-a-tab"},{"page":"home"},3]')).toEqual([
      { id: expect.any(String), page: 'home' },
    ]);
    expect(parseStoredTabs('{"tabs":["chat"]}')).toEqual([]);
    expect(parseStoredTabs('not json')).toEqual([]);
    expect(parseStoredTabs(null)).toEqual([]);
  });

  it('drops duplicate tab ids on restore', () => {
    expect(parseStoredTabs('[{"id":"a","page":"chat"},{"id":"a","page":"home"}]')).toEqual([
      tab('a'),
    ]);
  });
});
