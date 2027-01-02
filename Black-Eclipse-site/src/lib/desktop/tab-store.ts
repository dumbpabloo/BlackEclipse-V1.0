// ── Desktop tab + split store ─────────────────────────────────────────────────
// The tab strip used to own its tab list in component state, which was fine
// while only one page could be visible. Split view needs the pane host (in the
// SPA shell) and the strip to read the SAME tabs, active id and layout, so this
// tiny external store is the single source of truth. React lives in
// `components/layout/desktop-tab-bar.tsx`; the pure rules stay in `tabs.ts` and
// `split-layout.ts`.

'use client';

import { useSyncExternalStore } from 'react';
import type { AppTab } from '@/lib/app-tabs';
import type { NavGroup } from '@/lib/sidebar/config';
import {
  appendBrowserTab,
  appendTab,
  createTab,
  removeTab as removeTabRule,
  setTabBrowser,
  setTabConversation,
  setTabPage,
  type DesktopTab,
} from './tabs';
import {
  assignFocusedPane as assignPaneRule,
  focusPane as focusPaneRule,
  isSplit,
  moveTabIntoPane as moveTabIntoPaneRule,
  moveTabToSide as moveTabToSideRule,
  normalizeSplit,
  panesOf,
  reconcileSplit,
  removePane as removePaneRule,
  replacePaneTab as replacePaneTabRule,
  resizeSplitNode,
  singleLayout,
  splitPane,
  splitSelection,
  type SplitKind,
  type SplitSide,
  type SplitState,
} from './split-layout';

export interface DesktopState {
  tabs: DesktopTab[];
  activeId: string;
  /** True once a desktop shell has restored its tab list from storage. */
  restored: boolean;
  split: SplitState;
}

const bootId = 'boot';
const initialState: DesktopState = {
  tabs: [createTab('chat', bootId)],
  activeId: bootId,
  restored: false,
  split: singleLayout(bootId),
};

let state: DesktopState = initialState;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function commit(next: DesktopState): void {
  state = next;
  emit();
}

function resolve<T>(value: T | ((prev: T) => T), prev: T): T {
  return typeof value === 'function' ? (value as (prev: T) => T)(prev) : value;
}

function withTabs(tabs: DesktopTab[], activeId: string): DesktopState {
  const split = reconcileSplit(state.split, tabs, activeId);
  const nextActive =
    tabs.some((tab) => tab.id === activeId)
      ? activeId
      : isSplit(split)
        ? split.focused
        : tabs[0]?.id ?? '';
  return { ...state, tabs, activeId: nextActive, split };
}

/** Base layout for a target pane; single view re-anchors on a non-active tab. */
function baseForTarget(targetTabId: string): SplitState | null {
  const target = state.tabs.find((tab) => tab.id === targetTabId);
  if (!target || target.page !== 'chat') return null;
  if (panesOf(state.split).includes(targetTabId)) return state.split;
  if (!isSplit(state.split)) return singleLayout(targetTabId);
  return null;
}

export const desktopTabs = {
  getSnapshot(): DesktopState {
    return state;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  markRestored(): void {
    if (state.restored) return;
    commit({ ...state, restored: true });
  },

  /** Replace/restore the whole tab list (boot, external sync). */
  setTabs(value: DesktopTab[] | ((prev: DesktopTab[]) => DesktopTab[])): void {
    const tabs = resolve(value, state.tabs);
    if (tabs === state.tabs) return;
    commit(withTabs(tabs, state.activeId));
  },

  setActiveId(value: string | ((prev: string) => string)): void {
    const activeId = resolve(value, state.activeId);
    if (activeId === state.activeId) return;
    const split =
      isSplit(state.split) && panesOf(state.split).includes(activeId)
        ? { ...state.split, focused: activeId }
        : state.split;
    commit({ ...state, activeId, split });
  },

  /** Point the active tab at a page after in-app navigation. */
  setActiveTabPage(page: AppTab): void {
    const next = setTabPage(state.tabs, state.activeId, page);
    if (next === state.tabs) return;
    commit(withTabs(next, state.activeId));
  },

  /** Record the chat session a tab shows (per-tab binding). */
  bindConversation(tabId: string, conversationId: string | null): void {
    const next = setTabConversation(state.tabs, tabId, conversationId);
    if (next === state.tabs) return;
    commit(withTabs(next, state.activeId));
  },

  /** Open a new Browser tab in front, optionally at a URL. Returns its id. */
  openBrowserTab(url?: string, mode?: NavGroup): string {
    const { tabs, tab } = appendBrowserTab(state.tabs, url, mode);
    commit({ ...state, tabs, activeId: tab.id, split: singleLayout(tab.id) });
    return tab.id;
  },

  /** Persist the address/title of a Browser tab (no-op for other tabs). */
  setBrowserMeta(tabId: string, patch: { url?: string; title?: string }): void {
    const next = setTabBrowser(state.tabs, tabId, patch);
    if (next === state.tabs) return;
    commit({ ...state, tabs: next });
  },

  /** Restore a stored layout (already parsed against the tab list). */
  setSplit(split: SplitState): void {
    commit({ ...state, split });
  },

  /** Resize one split node's divider (percent given to the first child). */
  resizeSplit(nodeId: string, first: number): void {
    const split = resizeSplitNode(state.split, nodeId, first);
    if (split === state.split) return;
    commit({ ...state, split });
  },

  /**
   * Legacy split action (context menu / multi-select). Splits the selected chat
   * tabs in strip order. With fewer than two chat tabs a fresh chat tab is
   * appended so the split always has something to show in the second pane.
   */
  split(selectedIds: readonly string[], kind: Exclude<SplitKind, 'single'>, mode?: NavGroup, focusId?: string): void {
    let tabs = state.tabs;
    let picks = splitSelection(tabs, selectedIds, kind);
    if (!picks) {
      const added = appendTab(tabs, 'chat', mode, null);
      tabs = added.tabs;
      picks = splitSelection(tabs, [...selectedIds, added.tab.id], kind);
    }
    if (!picks) return;
    const focus = focusId && picks.includes(focusId)
      ? focusId
      : picks.includes(state.activeId)
        ? state.activeId
        : picks[0];
    const split = normalizeSplit(kind, picks, focus);
    const next = withTabs(tabs, focus);
    commit({ ...next, split });
  },

  /** Leave split view; the active (or given) tab fills the screen. */
  unsplit(tabId?: string): void {
    const id = tabId && state.tabs.some((tab) => tab.id === tabId) ? tabId : state.activeId;
    commit({ ...state, activeId: id, split: singleLayout(id) });
  },

  focusPane(tabId: string): void {
    if (!isSplit(state.split)) {
      this.setActiveId(tabId);
      return;
    }
    const split = focusPaneRule(state.split, tabId);
    commit({ ...state, activeId: tabId, split });
  },

  /** Open a tab in the focused pane, replacing what it showed. */
  assignFocusedPane(tabId: string): boolean {
    if (!isSplit(state.split)) {
      if (!state.tabs.some((tab) => tab.id === tabId)) return false;
      commit({ ...state, activeId: tabId, split: singleLayout(tabId) });
      return true;
    }
    const split = assignPaneRule(state.split, state.tabs, tabId);
    if (split === state.split) return false;
    commit({ ...state, activeId: tabId, split });
    return true;
  },

  /** Split the pane showing `targetTabId` on a side, putting `newTabId` there. */
  splitPaneWithTab(targetTabId: string, side: Exclude<SplitSide, 'center'>, newTabId: string): boolean {
    if (state.tabs.find((tab) => tab.id === newTabId)?.page !== 'chat') return false;
    const base = baseForTarget(targetTabId);
    if (!base) return false;
    const split = splitPane(base, targetTabId, side, newTabId);
    if (split === state.split) return false;
    commit({ ...state, activeId: newTabId, split });
    return true;
  },

  /** Move an existing tab into a side of another pane (drag a tab to an edge). */
  moveTabToSide(sourceTabId: string, targetTabId: string, side: Exclude<SplitSide, 'center'>): boolean {
    if (sourceTabId === targetTabId) return false;
    if (state.tabs.find((tab) => tab.id === sourceTabId)?.page !== 'chat') return false;
    const base = baseForTarget(targetTabId);
    if (!base) return false;
    const split = moveTabToSideRule(base, sourceTabId, targetTabId, side);
    if (split === state.split) return false;
    commit({ ...state, activeId: sourceTabId, split });
    return true;
  },

  /** Move an existing tab into a pane's view (drag a tab to the pane center). */
  moveTabIntoPane(sourceTabId: string, targetTabId: string): boolean {
    if (sourceTabId === targetTabId) {
      this.focusPane(targetTabId);
      return true;
    }
    if (state.tabs.find((tab) => tab.id === sourceTabId)?.page !== 'chat') return false;
    const split = moveTabIntoPaneRule(state.split, sourceTabId, targetTabId);
    if (split === state.split) return false;
    commit({ ...state, activeId: sourceTabId, split });
    return true;
  },

  /**
   * Show a conversation in one pane: focus its pane when already visible,
   * bind a fresh target pane, or replace the target pane with a new tab bound
   * to the conversation (the old tab stays open in the strip).
   */
  openConversationInPane(targetTabId: string, conversationId: string): boolean {
    const existing = state.tabs.find(
      (tab) => tab.conversationId === conversationId && panesOf(state.split).includes(tab.id),
    );
    if (existing) {
      this.focusPane(existing.id);
      return true;
    }
    const target = state.tabs.find((tab) => tab.id === targetTabId);
    if (!target) return false;
    if (target.page === 'chat' && target.conversationId === null) {
      const tabs = setTabConversation(state.tabs, target.id, conversationId);
      const split = focusPaneRule(state.split, target.id);
      commit({ ...state, tabs, activeId: target.id, split });
      return true;
    }
    const { tabs, tab } = appendTab(state.tabs, 'chat', target.mode, conversationId);
    const split = panesOf(state.split).includes(targetTabId)
      ? replacePaneTabRule(state.split, targetTabId, tab.id)
      : state.split;
    if (!panesOf(split).includes(tab.id)) return false;
    commit({ ...state, tabs, activeId: tab.id, split });
    return true;
  },

  /** Split a pane with an existing conversation (creates a tab bound to it). */
  splitPaneWithConversation(
    targetTabId: string,
    side: Exclude<SplitSide, 'center'>,
    conversationId: string,
  ): boolean {
    const existing = state.tabs.find(
      (tab) => tab.conversationId === conversationId && panesOf(state.split).includes(tab.id),
    );
    if (existing) {
      this.focusPane(existing.id);
      return true;
    }
    const target = state.tabs.find((tab) => tab.id === targetTabId);
    if (!target) return false;
    const base = baseForTarget(targetTabId);
    if (!base) return false;
    const { tabs, tab } = appendTab(state.tabs, 'chat', target.mode, conversationId);
    const split = splitPane(base, targetTabId, side, tab.id);
    if (split === state.split) return false;
    commit({ ...state, tabs, activeId: tab.id, split });
    return true;
  },

  /** Split a pane with a brand-new fresh chat. Returns the new tab id. */
  splitPaneWithFreshChat(
    targetTabId: string,
    side: Exclude<SplitSide, 'center'>,
    mode?: NavGroup,
  ): string | null {
    const target = state.tabs.find((tab) => tab.id === targetTabId);
    if (!target) return null;
    const base = baseForTarget(targetTabId);
    if (!base) return null;
    const { tabs, tab } = appendTab(state.tabs, 'chat', mode ?? target.mode, null);
    const split = splitPane(base, targetTabId, side, tab.id);
    if (split === state.split) return null;
    commit({ ...state, tabs, activeId: tab.id, split });
    return tab.id;
  },

  /**
   * Open a fresh chat in a pane (center drop). Reuses a fresh target pane or
   * replaces the target with a new fresh tab. Returns the fresh tab's id.
   */
  openFreshChatInPane(targetTabId: string, mode?: NavGroup): string | null {
    const target = state.tabs.find((tab) => tab.id === targetTabId);
    if (!target) return null;
    if (target.page === 'chat' && target.conversationId == null && panesOf(state.split).includes(target.id)) {
      const split = focusPaneRule(state.split, target.id);
      commit({ ...state, activeId: target.id, split });
      return target.id;
    }
    const { tabs, tab } = appendTab(state.tabs, 'chat', mode ?? target.mode, null);
    const split = panesOf(state.split).includes(targetTabId)
      ? replacePaneTabRule(state.split, targetTabId, tab.id)
      : state.split;
    if (!panesOf(split).includes(tab.id)) return null;
    commit({ ...state, tabs, activeId: tab.id, split });
    return tab.id;
  },

  /** Remove a pane from the layout; its tab stays open. */
  removePane(tabId: string): void {
    const split = removePaneRule(state.split, tabId);
    // Focus always belongs to a live pane; removing the focused pane hands
    // focus (and the active tab) to the surviving pane.
    commit({ ...state, activeId: split.focused || state.activeId, split });
  },

  /** Close a tab through the store (used by the pane chrome). */
  closeTab(tabId: string): void {
    const result = removeTabRule(state.tabs, tabId, state.activeId);
    if (result.tabs === state.tabs) return;
    const next = withTabs(result.tabs, result.activeId);
    commit({ ...next, activeId: result.activeId });
  },
};

export function useDesktopTabs(): DesktopState {
  return useSyncExternalStore(
    desktopTabs.subscribe,
    desktopTabs.getSnapshot,
    desktopTabs.getSnapshot,
  );
}

/** Test hook: reset the module singleton (never called by app code). */
export function resetDesktopTabsForTests(): void {
  state = initialState;
  emit();
}
