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
  normalizeSplit,
  reconcileSplit,
  removePane as removePaneRule,
  singleLayout,
  splitSelection,
  type SplitKind,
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
      : split.kind !== 'single'
        ? split.focused
        : tabs[0]?.id ?? '';
  return { ...state, tabs, activeId: nextActive, split };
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
      state.split.kind !== 'single' && state.split.panes.includes(activeId)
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

  /**
   * Split the selected chat tabs. With fewer than two chat tabs, a fresh chat
   * tab is appended so the split always has something to show in the second
   * pane. `mode` keeps the new tab in the sidebar mode the shell is showing.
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
    if (state.split.kind === 'single') {
      this.setActiveId(tabId);
      return;
    }
    const split = focusPaneRule(state.split, tabId);
    commit({ ...state, activeId: tabId, split });
  },

  /** Open a tab in the focused pane, replacing what it showed. */
  assignFocusedPane(tabId: string): boolean {
    if (state.split.kind === 'single') {
      if (!state.tabs.some((tab) => tab.id === tabId)) return false;
      commit({ ...state, activeId: tabId, split: singleLayout(tabId) });
      return true;
    }
    const split = assignPaneRule(state.split, state.tabs, tabId);
    if (split === state.split) return false;
    commit({ ...state, activeId: tabId, split });
    return true;
  },

  /** Remove a pane from the layout; its tab stays open. */
  removePane(tabId: string): void {
    const split = removePaneRule(state.split, tabId);
    const activeId = split.kind === 'single' ? split.focused : state.activeId;
    commit({ ...state, activeId, split });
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
