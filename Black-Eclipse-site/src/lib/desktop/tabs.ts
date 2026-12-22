// ── Desktop tab strip state ─────────────────────────────────────────────────
// The native shell adds a browser-style tab strip over the SPA's top-level
// pages. Tabs are INSTANCES, not a de-duplicated set of pages: `+` can create a
// second Chat (or Portfolio, …) tab, and navigating inside a tab moves that tab
// to the page you chose. This module owns the pure open/close/reorder rules and
// the localStorage hand-off so the shell restores the same tabs on relaunch.
// React lives in `components/layout/desktop-tab-bar.tsx`; keep this file
// framework-free so it can be tested without a DOM.

import { APP_TABS, type AppTab } from '@/lib/app-tabs';
import { matchesShortcut } from '@/lib/keyboard';
import { isNavGroup, type NavGroup } from '@/lib/sidebar/config';

const STORAGE_KEY = 'be_desktop_tabs_v2';
/** One-time repair after the app default moved back from Terminal to Agentic. */
const MODE_DEFAULT_MIGRATION_KEY = 'be_desktop_tabs_agentic_default_v1';
/** Which stored tab was in front, so a relaunch returns to it (not just tab 1). */
const ACTIVE_KEY = 'be_desktop_tabs_v2_active';
/** Pre-instances format: an array of page ids only. Read once on upgrade. */
const LEGACY_KEY = 'be_desktop_tabs_v1';
const TAB_SET = new Set<string>(APP_TABS);

export interface DesktopTab {
  /** Stable tab identity; survives page changes and relaunches. */
  id: string;
  page: AppTab;
  /**
   * The sidebar MENU MODE this tab was last showing (Terminal / Agentic / Bots /
   * Graph). Desktop tabs are in-page instances inside one browser shell, so the
   * sidebar's session-scoped mode would otherwise be shared by every tab —
   * switching to a Bots tab would drag a Command Center tab out of Terminal.
   * The strip records the mode here on switch and restores it on return.
   * Absent on upgraded stores; the shell then seeds it with the current mode.
   */
  mode?: NavGroup;
  /**
   * The chat session this tab is showing. Tabs are instances over ONE shell, so
   * without this every Chat tab would mirror whatever conversation happens to be
   * active — opening a new tab would replace the old tab's session.
   * `undefined` = never recorded (an upgraded store; adopt the live session),
   * `null` = an explicit fresh chat, otherwise the conversation id.
   */
  conversationId?: string | null;
  /** Last page shown by a Browser tab (restored on relaunch). */
  browserUrl?: string;
  /** Last document title of a Browser tab, shown in the tab strip. */
  browserTitle?: string;
}

/** Update a Browser tab's saved address/title without disturbing other tabs. */
export function setTabBrowser(
  tabs: DesktopTab[],
  id: string,
  patch: { url?: string; title?: string },
): DesktopTab[] {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1) return tabs;
  const current = tabs[index];
  const nextUrl = patch.url !== undefined ? patch.url : current.browserUrl;
  const nextTitle = patch.title !== undefined ? patch.title : current.browserTitle;
  if (nextUrl === current.browserUrl && nextTitle === current.browserTitle) return tabs;
  const next = [...tabs];
  const record: DesktopTab = { ...current };
  if (nextUrl) record.browserUrl = nextUrl;
  else delete record.browserUrl;
  if (nextTitle) record.browserTitle = nextTitle.slice(0, 200);
  else delete record.browserTitle;
  next[index] = record;
  return next;
}

/** Append a Browser tab instance, optionally opening a URL immediately. */
export function appendBrowserTab(
  tabs: DesktopTab[],
  url?: string,
  mode?: NavGroup,
): { tabs: DesktopTab[]; tab: DesktopTab } {
  const tab: DesktopTab = { id: newId(), page: 'browser' };
  if (mode) tab.mode = mode;
  if (url) tab.browserUrl = url;
  return { tabs: [...tabs, tab], tab };
}

let seq = 0;

function newId(): string {
  seq += 1;
  return `dt_${Date.now().toString(36)}_${seq}`;
}

export function createTab(page: AppTab, id?: string, mode?: NavGroup): DesktopTab {
  return mode ? { id: id ?? newId(), page, mode } : { id: id ?? newId(), page };
}

/** Record the sidebar mode a tab is showing, so returning to it restores that mode. */
export function setTabMode(tabs: DesktopTab[], id: string, mode: NavGroup): DesktopTab[] {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || tabs[index].mode === mode) return tabs;
  const next = [...tabs];
  next[index] = { ...next[index], mode };
  return next;
}

/**
 * True when a "new chat" request must NOT replace the active tab's session:
 * the tab is showing a conversation whose run is still streaming, so the new
 * session belongs in a fresh tab and the busy tab stays bound to its run.
 */
export function newChatNeedsFreshTab(
  tab: DesktopTab | undefined,
  runningConversationIds: readonly string[],
): boolean {
  if (!tab || tab.page !== 'chat' || !tab.conversationId) return false;
  return runningConversationIds.includes(tab.conversationId);
}

/** Record the chat session a tab is showing (`null` = its fresh, unsaved chat). */
export function setTabConversation(
  tabs: DesktopTab[],
  id: string,
  conversationId: string | null,
): DesktopTab[] {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || tabs[index].conversationId === conversationId) return tabs;
  const next = [...tabs];
  next[index] = { ...next[index], conversationId };
  return next;
}

/**
 * What a launch should do with the tab that was in front:
 * - `chat`  → restore the conversation bound to that tab,
 * - `fresh` → the tab was on its own unsaved chat, so keep the launch blank,
 * - `live`  → no binding (legacy row / another page): leave the launch alone.
 *
 * A stored `conversationId` is the ONLY reason a launch reopens a conversation.
 * "Most recently active" must never be used as a boot target: it made every new
 * app session show the previous chat.
 */
export type LaunchSession =
  | { kind: 'chat'; conversationId: string }
  | { kind: 'fresh' }
  | { kind: 'live' };

export function launchSessionFor(tab: DesktopTab | undefined): LaunchSession {
  if (!tab || tab.page !== 'chat') return { kind: 'live' };
  if (tab.conversationId === null) return { kind: 'fresh' };
  if (typeof tab.conversationId === 'string' && tab.conversationId) {
    return { kind: 'chat', conversationId: tab.conversationId };
  }
  return { kind: 'live' };
}

export function isAppTab(value: unknown): value is AppTab {
  return typeof value === 'string' && TAB_SET.has(value);
}

/** Append a tab instance (duplicates of a page are allowed). A new tab starts
 *  in the mode the user is currently looking at. Pass `conversationId: null`
 *  for a brand-new chat; omit it to adopt whatever session the shell has. */
export function appendTab(
  tabs: DesktopTab[],
  page: AppTab,
  mode?: NavGroup,
  conversationId?: string | null,
): { tabs: DesktopTab[]; tab: DesktopTab } {
  const tab: DesktopTab = createTab(page, undefined, mode);
  if (conversationId !== undefined) tab.conversationId = conversationId;
  return { tabs: [...tabs, tab], tab };
}

/** Move the tab with `id` to the index currently occupied by `before`. */
export function moveTab(tabs: DesktopTab[], id: string, before: string): DesktopTab[] {
  const from = tabs.findIndex((tab) => tab.id === id);
  const to = tabs.findIndex((tab) => tab.id === before);
  if (from === -1 || to === -1 || from === to) return tabs;
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Close `id`. The last tab is never removed (there is always a page in front of
 * the user). Closing the active tab activates the neighbour to its right, or
 * the new last tab when it was the right-most one.
 */
export function removeTab(
  tabs: DesktopTab[],
  id: string,
  activeId: string,
): { tabs: DesktopTab[]; activeId: string } {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || tabs.length <= 1) return { tabs, activeId };

  const next = tabs.filter((tab) => tab.id !== id);
  if (id !== activeId) return { tabs: next, activeId };
  return { tabs: next, activeId: next[Math.min(index, next.length - 1)].id };
}

/** Point the active tab at a page after in-app navigation. */
export function setTabPage(tabs: DesktopTab[], id: string, page: AppTab): DesktopTab[] {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || tabs[index].page === page) return tabs;
  const next = [...tabs];
  next[index] = { ...next[index], page };
  return next;
}

/** Move the tab with `id` one slot left (`delta < 0`) or right (`delta > 0`).
 *  Returns the same array at the edges. */
export function moveTabBy(tabs: DesktopTab[], id: string, delta: number): DesktopTab[] {
  const from = tabs.findIndex((tab) => tab.id === id);
  if (from === -1 || delta === 0) return tabs;
  const to = Math.min(tabs.length - 1, Math.max(0, from + delta));
  if (to === from) return tabs;
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Move the tab with `id` to the first or last slot. */
export function moveTabToEdge(tabs: DesktopTab[], id: string, edge: 'first' | 'last'): DesktopTab[] {
  return moveTabBy(tabs, id, edge === 'first' ? -tabs.length : tabs.length);
}

export type DesktopTabCommand =
  | { type: 'new-tab' }
  | { type: 'new-agent-tab' }
  | { type: 'close' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'select'; index: number };

type TabShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

/**
 * Translate a keydown into a tab-strip command. Kept pure so the React strip
 * and its tests share one definition. Only desktop chords live here; the
 * browser lane is gone, so Ctrl/Cmd+N/T/W are available to the app.
 */
export function desktopTabCommand(event: TabShortcutEvent): DesktopTabCommand | null {
  if (matchesShortcut(event, 'mod+n') || matchesShortcut(event, 'mod+alt+n')) {
    return { type: 'new-agent-tab' };
  }
  if (matchesShortcut(event, 'mod+t')) return { type: 'new-tab' };
  if (matchesShortcut(event, 'mod+w')) return { type: 'close' };
  if (matchesShortcut(event, 'mod+shift+tab')) return { type: 'previous' };
  if (matchesShortcut(event, 'mod+tab')) return { type: 'next' };
  // Some WebViews consume Ctrl+Tab; Page Up / Down stays available.
  if (matchesShortcut(event, 'ctrl+pageup')) return { type: 'previous' };
  if (matchesShortcut(event, 'ctrl+pagedown')) return { type: 'next' };
  for (let position = 1; position <= 9; position += 1) {
    if (matchesShortcut(event, `mod+${position}`)) {
      return { type: 'select', index: position - 1 };
    }
  }
  return null;
}

/** The tab a positional command means. Index 8 is the `9` slot (last tab);
 *  anything past the end clamps to the final tab, matching browser behaviour. */
export function tabAtPosition(tabs: readonly DesktopTab[], index: number): DesktopTab | undefined {
  if (tabs.length === 0) return undefined;
  const target = index === 8 ? tabs.length - 1 : Math.min(index, tabs.length - 1);
  return tabs[target];
}

/** The tab one slot after / before `activeId`, wrapping at both ends. */
export function cycleTab(
  tabs: readonly DesktopTab[],
  activeId: string,
  direction: 1 | -1,
): DesktopTab | undefined {
  if (tabs.length < 2) return undefined;
  const current = tabs.findIndex((tab) => tab.id === activeId);
  if (current === -1) return undefined;
  return tabs[(current + direction + tabs.length) % tabs.length];
}

/** Recover stored tabs, dropping malformed entries and duplicate ids. */
export function parseStoredTabs(raw: string | null): DesktopTab[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: DesktopTab[] = [];
    for (const item of parsed) {
      // Current shape: { id, page }. Legacy shape: a bare page id.
      const candidate = typeof item === 'string' ? { id: newId(), page: item } : item;
      if (!candidate || typeof candidate !== 'object') continue;
      const { id, page, mode, conversationId, browserUrl, browserTitle } = candidate as {
        id?: unknown;
        page?: unknown;
        mode?: unknown;
        conversationId?: unknown;
        browserUrl?: unknown;
        browserTitle?: unknown;
      };
      if (!isAppTab(page)) continue;
      const tabId = typeof id === 'string' && id.trim() ? id : newId();
      if (seen.has(tabId)) continue;
      seen.add(tabId);
      const tab: DesktopTab = isNavGroup(mode) ? { id: tabId, page, mode } : { id: tabId, page };
      // A non-string, non-null value is malformed: drop it and let the shell
      // adopt the live session rather than restoring a bogus id.
      if (conversationId === null || typeof conversationId === 'string') {
        tab.conversationId = conversationId;
      }
      if (typeof browserUrl === 'string' && browserUrl.trim()) tab.browserUrl = browserUrl;
      if (typeof browserTitle === 'string' && browserTitle.trim()) tab.browserTitle = browserTitle.slice(0, 200);
      out.push(tab);
    }
    return out;
  } catch {
    return [];
  }
}

export function readStoredTabs(): DesktopTab[] {
  if (typeof window === 'undefined') return [];
  try {
    const current = window.localStorage.getItem(STORAGE_KEY);
    if (current) {
      const tabs = parseStoredTabs(current);
      // The previous release defaulted fresh shells to Terminal and stamped
      // that default onto saved tab records; drop only those terminal stamps
      // once so the app opens back in Agentic while later user choices stick.
      if (!window.localStorage.getItem(MODE_DEFAULT_MIGRATION_KEY)) {
        let changed = false;
        const migrated = tabs.map((tab) => {
          if (tab.mode !== 'terminal') return tab;
          changed = true;
          const rest = { ...tab };
          delete rest.mode;
          return rest;
        });
        window.localStorage.setItem(MODE_DEFAULT_MIGRATION_KEY, '1');
        if (changed) saveStoredTabs(migrated);
        return migrated;
      }
      return tabs;
    }
    const legacy = window.localStorage.getItem(LEGACY_KEY);
    const migrated = parseStoredTabs(legacy);
    if (migrated.length > 0) saveStoredTabs(migrated);
    return migrated;
  } catch {
    return [];
  }
}

export function saveStoredTabs(tabs: DesktopTab[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tabs));
  } catch {
    // Quota / private mode: the strip still works for this session.
  }
}

/** The tab that was in front at the last save (callers validate it still exists). */
export function readStoredActiveId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const id = window.localStorage.getItem(ACTIVE_KEY);
    return id && id.trim() ? id : null;
  } catch {
    return null;
  }
}

export function saveStoredActiveId(id: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Quota / private mode: the strip still works for this session.
  }
}
