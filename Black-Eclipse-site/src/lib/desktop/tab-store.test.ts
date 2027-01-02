import { beforeEach, describe, expect, it } from 'vitest';
import { desktopTabs, resetDesktopTabsForTests } from './tab-store';
import { createTab, type DesktopTab } from './tabs';
import { isSplit, panesOf } from './split-layout';

function seed(tabs: DesktopTab[], activeId: string): void {
  desktopTabs.setTabs(tabs);
  desktopTabs.setActiveId(activeId);
}

describe('desktop tab store split actions', () => {
  beforeEach(() => resetDesktopTabsForTests());

  it('splits a pane to a side and focuses the new pane', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b')], 'a');
    expect(desktopTabs.moveTabToSide('b', 'a', 'right')).toBe(true);
    const snap = desktopTabs.getSnapshot();
    expect(isSplit(snap.split)).toBe(true);
    expect(panesOf(snap.split)).toEqual(['a', 'b']);
    expect(snap.split.focused).toBe('b');
    expect(snap.activeId).toBe('b');
  });

  it('resizes a split node through the store', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b')], 'a');
    desktopTabs.moveTabToSide('b', 'a', 'right');
    const root = desktopTabs.getSnapshot().split.root;
    if (!root || root.type !== 'split') throw new Error('expected split');
    desktopTabs.resizeSplit(root.id, 30);
    const next = desktopTabs.getSnapshot().split.root;
    expect(next && next.type === 'split' ? next.sizes : null).toEqual([30, 70]);
  });

  it('opens an already-visible conversation by focusing its pane, never duplicating', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b')], 'a');
    desktopTabs.moveTabToSide('b', 'a', 'right');
    const before = desktopTabs.getSnapshot().tabs.length;
    desktopTabs.openConversationInPane('a', 'conv-1');
    const snap = desktopTabs.getSnapshot();
    expect(snap.tabs.length).toBe(before + 1);
    expect(snap.tabs.find((tab) => tab.id === snap.split.focused)?.conversationId).toBe('conv-1');
    const count = desktopTabs.getSnapshot().tabs.length;
    desktopTabs.focusPane('b');
    desktopTabs.splitPaneWithConversation('b', 'bottom', 'conv-1');
    const after = desktopTabs.getSnapshot();
    expect(after.tabs.length).toBe(count);
    expect(after.split.focused).toBe(
      after.tabs.find((tab) => tab.conversationId === 'conv-1')?.id,
    );
  });

  it('replaces the focused pane when opening a conversation in a non-fresh pane', () => {
    seed(
      [createTab('chat', 'a'), createTab('chat', 'b'), createTab('chat', 'c')],
      'a',
    );
    desktopTabs.bindConversation('a', 'conv-old');
    desktopTabs.moveTabToSide('b', 'a', 'right');
    desktopTabs.focusPane('a');
    desktopTabs.openConversationInPane('a', 'conv-new');
    const snap = desktopTabs.getSnapshot();
    const focused = snap.tabs.find((tab) => tab.id === snap.split.focused);
    expect(focused?.conversationId).toBe('conv-new');
    expect(panesOf(snap.split)).toContain('b');
    // The old tab stays open in the strip with its own binding intact.
    expect(snap.tabs.find((tab) => tab.id === 'a')?.conversationId).toBe('conv-old');
  });

  it('reuses a fresh target pane for an incoming conversation', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b')], 'a');
    desktopTabs.bindConversation('a', null);
    desktopTabs.moveTabToSide('b', 'a', 'right');
    desktopTabs.focusPane('a');
    const count = desktopTabs.getSnapshot().tabs.length;
    desktopTabs.openConversationInPane('a', 'conv-x');
    const snap = desktopTabs.getSnapshot();
    expect(snap.tabs.length).toBe(count);
    expect(snap.tabs.find((tab) => tab.id === 'a')?.conversationId).toBe('conv-x');
    expect(snap.split.focused).toBe('a');
  });

  it('splits with a fresh chat and keeps the old panes', () => {
    seed([createTab('chat', 'a')], 'a');
    const fresh = desktopTabs.splitPaneWithFreshChat('a', 'bottom');
    expect(fresh).toBeTruthy();
    const snap = desktopTabs.getSnapshot();
    expect(isSplit(snap.split)).toBe(true);
    expect(panesOf(snap.split)).toEqual(['a', fresh]);
    expect(snap.activeId).toBe(fresh);
  });

  it('hands focus to the surviving pane when the focused pane is removed', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b')], 'a');
    desktopTabs.moveTabToSide('b', 'a', 'right');
    desktopTabs.focusPane('b');
    desktopTabs.removePane('b');
    const snap = desktopTabs.getSnapshot();
    expect(isSplit(snap.split)).toBe(false);
    expect(snap.split.focused).toBe('a');
    expect(snap.activeId).toBe('a');
    expect(snap.tabs.some((tab) => tab.id === 'b')).toBe(true);
  });

  it('moves a tab into the center of a pane (replaces its view)', () => {
    seed([createTab('chat', 'a'), createTab('chat', 'b'), createTab('chat', 'c')], 'a');
    desktopTabs.moveTabToSide('b', 'a', 'right');
    desktopTabs.moveTabIntoPane('c', 'a');
    const snap = desktopTabs.getSnapshot();
    expect(panesOf(snap.split)).toEqual(['c', 'b']);
    expect(snap.split.focused).toBe('c');
    expect(snap.tabs.some((tab) => tab.id === 'a')).toBe(true);
  });

  it('refuses to split with a non-chat tab as the source', () => {
    seed([createTab('portfolio', 'p'), createTab('chat', 'a')], 'a');
    expect(desktopTabs.moveTabToSide('p', 'a', 'right')).toBe(false);
    expect(desktopTabs.moveTabIntoPane('p', 'a')).toBe(false);
    expect(isSplit(desktopTabs.getSnapshot().split)).toBe(false);
  });

  it('refuses to split with a non-chat tab as the new pane', () => {
    seed([createTab('chat', 'a'), createTab('portfolio', 'p')], 'a');
    expect(desktopTabs.splitPaneWithTab('a', 'right', 'p')).toBe(false);
    expect(isSplit(desktopTabs.getSnapshot().split)).toBe(false);
  });
});
