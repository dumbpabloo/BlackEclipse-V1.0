'use client';

// ── Desktop tab strip ────────────────────────────────────────────────────────
// Rendered only inside the Tauri shell. The native window is frameless, so this
// bar is also the window chrome: tabs on the left, a drag region through the
// empty space, and minimize / maximize / close at the right. The browser front
// door never mounts it — `hasDesktopShell()` gates on Tauri's global bridge.
//
// Tabs are INSTANCES, not a de-duplicated page set. `+` appends a real tab that
// starts on the Chat page with a fresh session; navigating inside that tab moves
// it to the page the user picks (sidebar, palette, deep link). Closing the last
// tab is refused. Switching a tab calls `onSelectTab`, so the existing
// keep-alive panels preserve each page.
//
// Window chrome prefers the core window API (minimize / toggleMaximize / close /
// startDragging) and falls back to the `be-window-action` event bridge used by
// older shells. Both paths are needed: the event bridge avoids app-command ACLs,
// while the core API is the one Tauri guarantees for remote origins.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRunningConversationIds } from '@/lib/agent/use-agent-run';
import { useWorkingGoalSessionIds } from '@/lib/harness/use-working-sessions';
import {
  ChartLine,
  Code,
  Columns3,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  Ghost,
  GitBranch,
  Grid2x2,
  ListChecks,
  Minus,
  Palette,
  PanelLeft,
  PanelRight,
  Plus,
  Rows3,
  Settings,
  Square,
  X,
  type LucideIcon,
} from '@/lib/icons';
import type { AppTab } from '@/lib/app-tabs';
import { desktopTabs, useDesktopTabs } from '@/lib/desktop/tab-store';
import { emitBrowser } from '@/lib/browser/bridge';
import { browserViewId } from '@/lib/browser/url';
import {
  isSplit,
  panesOf,
  parseStoredSplit,
  readStoredSplit,
  saveStoredSplit,
  type SplitSide,
} from '@/lib/desktop/split-layout';
import { dragSession } from '@/lib/desktop/drag-session';
import { DEFAULT_SIDEBAR_SECTIONS } from '@/lib/sidebar/config';
import { navLabelKey } from '@/lib/i18n/nav';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { canHandleKeyboardEvent, hasBlockingKeyboardDialog, isKeyboardEventAvailable } from '@/lib/keyboard';
import { useKeyboardShortcutsStore } from '@/hooks/use-page-shortcuts';
import { useWindowGlass } from '@/lib/desktop/window-glass';
import {
  appendTab,
  cycleTab,
  desktopTabCommand,
  launchSessionFor,
  moveTab,
  moveTabBy,
  moveTabToEdge,
  newChatNeedsFreshTab,
  tabAtPosition,
  readStoredActiveId,
  readStoredTabs,
  removeTab,
  saveStoredActiveId,
  saveStoredTabs,
  setTabConversation,
  setTabMode,
  setTabPage,
  type DesktopTab,
} from '@/lib/desktop/tabs';
import { useSidebarConfigStore } from '@/lib/sidebar/store';
import { useWorkbenchStore, useHydrateWorkbench } from '@/lib/workbench/store';
import { UpdateButton } from '@/components/layout/update-button';
import { NotificationCenter } from '@/components/layout/notification-center';
import { MacTrafficLights } from '@/components/layout/mac-traffic-lights';
import { DotGrid } from '@/components/ui/ascii-loader';
import { isMacPlatform } from '@/lib/desktop/platform';

interface TabMeta {
  label: string;
  icon: LucideIcon;
}

const NAV_META = new Map<AppTab, TabMeta>(
  DEFAULT_SIDEBAR_SECTIONS.map((section) => [
    section.id,
    { label: section.label, icon: section.icon },
  ]),
);

/** Pages reachable without a permanent sidebar entry still deserve a tab. */
const EXTRA_META: Partial<Record<AppTab, TabMeta>> = {
  chart: { label: 'Chart', icon: ChartLine },
  settings: { label: 'Settings', icon: Settings },
  tasks: { label: 'Tasks', icon: ListChecks },
  pages: { label: 'Pages', icon: FileText },
  'ui-builder': { label: 'UI Builder', icon: Palette },
  backtest: { label: 'Backtest', icon: FlaskConical },
  'research-data': { label: 'Research Data', icon: Database },
  'factor-lab': { label: 'Factor Lab', icon: FlaskConical },
  'ml-lab': { label: 'ML Lab', icon: Cpu },
  'graph-studio': { label: 'Graph Studio', icon: GitBranch },
  code: { label: 'Code', icon: Code },
  bots: { label: 'Bots', icon: Ghost },
};

function metaFor(tab: AppTab): TabMeta {
  return (
    NAV_META.get(tab) ??
    EXTRA_META[tab] ?? {
      label: tab.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      icon: FileText,
    }
  );
}

function hasDesktopShell(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window as unknown as {
    __TAURI__?: unknown;
    __TAURI_INTERNALS__?: unknown;
  };
  return Boolean(bridge.__TAURI__ || bridge.__TAURI_INTERNALS__);
}

type WindowAction = 'minimize' | 'toggle-maximize' | 'close' | 'start-drag';

interface TauriWindowApi {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
}

/** The core window object Tauri injects into the page (`withGlobalTauri`). */
function tauriWindow(): TauriWindowApi | null {
  if (typeof window === 'undefined') return null;
  try {
    const bridge = window as unknown as {
      __TAURI__?: { window?: { getCurrentWindow?: () => TauriWindowApi } };
    };
    return bridge.__TAURI__?.window?.getCurrentWindow?.() ?? null;
  } catch {
    return null;
  }
}

/** Old-shell fallback: the injected script forwards this to Rust. */
function eventFallback(action: WindowAction): void {
  window.dispatchEvent(new CustomEvent('be-window-action', { detail: { action } }));
}

function windowAction(action: Exclude<WindowAction, 'start-drag'>): void {
  const win = tauriWindow();
  if (!win) {
    eventFallback(action);
    return;
  }
  const run =
    action === 'minimize'
      ? win.minimize
      : action === 'toggle-maximize'
        ? win.toggleMaximize
        : win.close;
  try {
    Promise.resolve(run.call(win)).catch(() => eventFallback(action));
  } catch {
    eventFallback(action);
  }
}

function beginWindowDrag(): void {
  const win = tauriWindow();
  if (!win) {
    eventFallback('start-drag');
    return;
  }
  try {
    Promise.resolve(win.startDragging()).catch(() => eventFallback('start-drag'));
  } catch {
    eventFallback('start-drag');
  }
}

function isChromeTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !(el && typeof el.closest === 'function' && el.closest('[data-be-no-drag]'));
}

export function DesktopTabBar({
  activeTab,
  conversationId,
  conversations,
  onSelectTab,
  onSelectConversation,
  onNewChat,
  hidden = false,
}: {
  activeTab: AppTab;
  /** The shell's live chat session: a conversation id or `null` for a fresh chat. */
  conversationId?: string | null;
  /** Transcript list, so a Chat tab can be named after the session it shows. */
  conversations?: ReadonlyArray<{ id: string; title: string }>;
  onSelectTab: (tab: AppTab) => void;
  /** Load an existing chat into the shell when its tab is restored. */
  onSelectConversation?: (id: string) => void;
  /** `+` starts a fresh session and lands the new tab on the Chat page. */
  onNewChat?: () => void;
  /**
   * Hide the strip without unmounting it (immersive surfaces such as the
   * Investor Eye full map). Unmounting would reset the tab list to the boot tab.
   */
  hidden?: boolean;
}) {
  const t = useT();
  // Applies the persisted glass-window preference at shell boot (and tells Rust
  // to apply the acrylic). Mounted for the life of the app, unlike Settings.
  useWindowGlass();
  // Per-tab run indicator: the tab strip is the only place that can show which
  // conversation is still working while another tab has focus (the Agent
  // Workspace is a single projection by design). Two sources: a live chat run
  // from the run manager, and a `/goal` turn in the Python harness, which is a
  // background task with no chat run of its own.
  const runningConversationIds = useRunningConversationIds();
  const workingGoalSessionIds = useWorkingGoalSessionIds();
  const bootTab = useRef(activeTab);
  const bootId = useRef('boot');
  const [desktop, setDesktop] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [restored, setRestored] = useState(false);
  const { tabs, activeId, split } = useDesktopTabs();
  const setTabs = desktopTabs.setTabs;
  const setActiveId = desktopTabs.setActiveId;
  // Multi-select for the split action. Ctrl/Cmd-click toggles a tab into the
  // selection without switching page; Shift-click selects a range.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionAnchorRef = useRef<string | null>(null);
  // Right-click context menu for a tab (split actions live here, not in chrome).
  const [contextMenu, setContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // Sidebar visibility is one shared control: the fully-hidden state unmounts
  // it, and this title-bar button is the way back in.
  const collapsed = useSidebarConfigStore((s) => s.collapsed);
  const toggleSidebar = useSidebarConfigStore((s) => s.toggleSidebar);
  const sidebarVisible = !collapsed;
  // The Workbench launcher is the shell's right column; this button is its
  // title-bar door (Ctrl+Alt+B is the keyboard equivalent).
  useHydrateWorkbench();
  const workbenchOpen = useWorkbenchStore((s) => s.open);
  const toggleWorkbench = useWorkbenchStore((s) => s.toggle);
  const tabListRef = useRef<HTMLDivElement>(null);
  // Pointer-based reorder. HTML5 drag-and-drop is the fragile path inside the
  // Tauri shell (WebView2 replaces the page's drag handler with Tauri's file-drop
  // handler unless the native window opts out), so tabs reorder with plain
  // pointer events: they work in the browser, in the desktop webview, and on a
  // shell that predates the native opt-out. A mouse/pen only — touch keeps
  // scrolling the strip.
  const pointerDragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  // Set when a real drag moved the tab, so the pointerup does not also select it.
  const suppressClickRef = useRef(false);
  // FLIP snapshot: the strip's rects just before a reorder. The layout effect
  // below animates each tab from its old X to its new X, so a drag reads as a
  // smooth slide instead of an instant swap.
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  // Live FLIP animations, cancelled when a newer reorder lands so rapid drags
  // never stack two transforms on the same tab.
  const flipAnimationsRef = useRef<Map<string, Animation>>(new Map());

  const captureTabRects = useCallback(() => {
    const strip = tabListRef.current;
    if (!strip) return;
    const rects = new Map<string, DOMRect>();
    strip.querySelectorAll<HTMLElement>('[data-tab-id]').forEach((el) => {
      const id = el.dataset.tabId;
      if (id) rects.set(id, el.getBoundingClientRect());
    });
    flipRectsRef.current = rects;
  }, []);

  const setDragCursor = useCallback((active: boolean) => {
    if (typeof document === 'undefined') return;
    // The grab cursor belongs to an ACTIVE drag only — hovering a tab shows the
    // normal arrow, so the strip does not advertise a drag handle it does not have.
    document.documentElement.style.cursor = active ? 'grabbing' : '';
  }, []);

  useEffect(() => () => setDragCursor(false), [setDragCursor]);

  // Detect the shell after mount (the Tauri bridge does not exist during SSR).
  // Restore the previous session's tabs once, keeping the URL/boot page open.
  // The tab that was in front last time wins when it still shows the boot page,
  // so a relaunch returns to the session the user left, not merely the first tab.
  useEffect(() => {
    if (!hasDesktopShell()) return;
    setDesktop(true);
    setIsMac(isMacPlatform());
    const stored = readStoredTabs();
    let nextTabs: DesktopTab[] = desktopTabs.getSnapshot().tabs;
    let nextActive = desktopTabs.getSnapshot().activeId;
    if (stored.length > 0) {
      const lastActive = readStoredActiveId();
      const preferred = lastActive
        ? stored.find((tab) => tab.id === lastActive && tab.page === bootTab.current)
        : undefined;
      const boot = preferred ?? stored.find((tab) => tab.page === bootTab.current);
      if (boot) {
        // Seed an upgraded tab (stored before modes were part of the record)
        // with the mode this shell is already showing, then restore the mode
        // that tab had last time.
        const mode = useSidebarConfigStore.getState().mode;
        nextTabs = setTabMode(stored, boot.id, mode);
        nextActive = boot.id;
        if (boot.mode) useSidebarConfigStore.getState().applyTabMode(boot.mode);
      } else {
        const added = appendTab(stored, bootTab.current, useSidebarConfigStore.getState().mode);
        nextTabs = added.tabs;
        nextActive = added.tab.id;
      }
    }
    setTabs(nextTabs);
    setActiveId(nextActive);
    desktopTabs.setSplit(parseStoredSplit(readStoredSplit(), nextTabs, nextActive));
    desktopTabs.markRestored();
    setRestored(true);
  }, []);

  // The sidebar's menu mode is per SHELL (sessionStorage), but desktop tabs are
  // in-page instances inside ONE shell — so without this every tab would share
  // one mode. Each tab records the mode it was showing and restores it when it
  // becomes active, so a Bots tab and a Command Center tab keep their own menu.
  //
  // Declared after the Sidebar's own mode-sync effect in the tree, so applying a
  // tab's saved mode wins even when that tab's page would otherwise force the
  // page's mode.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => {
    if (!desktop) return;
    const tab = tabsRef.current.find((item) => item.id === activeId);
    if (!tab) return;
    const store = useSidebarConfigStore.getState();
    if (tab.mode) {
      if (tab.mode !== store.mode) store.applyTabMode(tab.mode);
    } else {
      setTabs((prev) => setTabMode(prev, activeId, store.mode));
    }
  }, [desktop, activeId]);

  useEffect(() => {
    if (!desktop) return;
    // Every mode change (switcher, shortcut, navigation) belongs to the tab in
    // front, so write it back into that tab's record.
    return useSidebarConfigStore.subscribe((state, prev) => {
      if (state.mode === prev.mode) return;
      setTabs((current) => setTabMode(current, activeIdRef.current, state.mode));
    });
  }, [desktop]);

  // In-app navigation (sidebar, palette, deep link) moves the ACTIVE tab. When
  // that navigation lands on Chat, the tab adopts the session now in front, so
  // a later switch back restores what this tab was actually showing.
  const prevSplitForSessionRef = useRef(isSplit(split));
  useEffect(() => {
    const wasSplit = prevSplitForSessionRef.current;
    const nowSplit = isSplit(split);
    prevSplitForSessionRef.current = nowSplit;
    if (!desktop) return;
    setTabs((prev) => {
      const next = setTabPage(prev, activeId, activeTab);
      const live = conversationIdRef.current;
      if (activeTab !== 'chat' || nowSplit || !bootSessionRef.current || live === undefined) return next;
      // Collapsing split: the live session may still be the closed pane's;
      // the surviving tab restores its own binding instead.
      if (wasSplit && !nowSplit) return next;
      return setTabConversation(next, activeId, live);
    });
  }, [activeTab, activeId, desktop, split]);

  useEffect(() => {
    if (!desktop || !restored) return;
    saveStoredTabs(tabs);
  }, [tabs, desktop, restored]);

  // Remember which tab was in front so a relaunch returns to that one instead
  // of the first stored tab (which may belong to a different session).
  useEffect(() => {
    if (!desktop || !restored) return;
    saveStoredActiveId(activeId);
  }, [desktop, restored, activeId]);

  // Persist the pane layout alongside the tab list, so a relaunch restores the
  // same split without re-opening conversations that are no longer bound.
  useEffect(() => {
    if (!desktop || !restored) return;
    saveStoredSplit(split);
  }, [desktop, restored, split]);

  // Drop selections whose tab was closed (or moved out of the list).
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(tabs.map((tab) => tab.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (live.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [tabs]);

  const onSelectConversationRef = useRef(onSelectConversation);
  onSelectConversationRef.current = onSelectConversation;
  const onNewChatRef = useRef(onNewChat);
  onNewChatRef.current = onNewChat;
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;
  // True once the launch tab's own session has been settled. Until then the
  // shell's session prop is still the pre-hydration `null`, and writing it into
  // the restored tab would erase the conversation the tab was bound to.
  const bootSessionRef = useRef(false);
  // True while the launch tab's saved conversation is being restored. The
  // binding effect above must not rewrite the tab to the launch's blank state
  // before that restore lands.
  const bootRestorePendingRef = useRef(false);

  // Keep the ACTIVE tab's binding current without a tab switch: sending a
  // message materialises a conversation, and picking a chat from history
  // changes it. Written to the tab record so switching away and back is stable.
  // Declared BEFORE the boot effect: on launch it must stay inert until the
  // boot session has been settled from the stored record.
  const prevSplitStateRef = useRef(isSplit(split));
  useEffect(() => {
    const wasSplit = prevSplitStateRef.current;
    const nowSplit = isSplit(split);
    prevSplitStateRef.current = nowSplit;
    if (!desktop || !bootSessionRef.current || bootRestorePendingRef.current || conversationId === undefined) return;
    if (activeTab !== 'chat') return;
    // In split view every pane's binding is maintained by the pane itself. The
    // shell's active conversation can briefly belong to another pane, so writing
    // it into the active tab here would corrupt that pane's transcript.
    if (nowSplit && panesOf(split).includes(activeId)) return;
    // Leaving split: the shell conversation can still be the closed pane's.
    // The shell restores the surviving tab's own binding; never overwrite it
    // with the stale conversation in between.
    if (wasSplit && !nowSplit) return;
    // Starting a NEW session while this tab's conversation is still running
    // must not erase the tab that is showing that run. Give the new session its
    // own tab and leave the busy tab bound to its conversation, so switching
    // back lands on the live task instead of a blank chat.
    if (conversationId === null) {
      const current = tabsRef.current.find((item) => item.id === activeIdRef.current);
      if (newChatNeedsFreshTab(current, runningConversationIds)) {
        const { tabs: next, tab } = appendTab(
          tabsRef.current,
          'chat',
          useSidebarConfigStore.getState().mode,
          null,
        );
        setTabs(next);
        setActiveId(tab.id);
        return;
      }
    }
    setTabs((prev) => setTabConversation(prev, activeId, conversationId));
  }, [desktop, activeId, activeTab, conversationId, runningConversationIds, split]);

  // Restore the launch tab's chat session, once. Deferred one tick so the
  // shell's own mount effects have hydrated the transcript cache first. A launch
  // itself is blank: only a tab explicitly bound to a conversation reopens one.
  // A tab that was on its own fresh chat stays fresh, and a legacy tab
  // (`undefined`) leaves the blank launch alone.
  useEffect(() => {
    if (!desktop || !restored || bootSessionRef.current) return;
    bootSessionRef.current = true;
    const tab = tabsRef.current.find((item) => item.id === activeId);
    const launch = launchSessionFor(tab);
    if (launch.kind === 'fresh') {
      onNewChatRef.current?.();
      return;
    }
    if (launch.kind !== 'chat') return;
    const conversation = launch.conversationId;
    bootRestorePendingRef.current = true;
    const timer = window.setTimeout(() => {
      onSelectConversationRef.current?.(conversation);
      bootRestorePendingRef.current = false;
    }, 0);
    return () => {
      bootRestorePendingRef.current = false;
      window.clearTimeout(timer);
    };
  }, [desktop, restored, activeId]);

  // Persist the live session into the tab that is about to leave the front.
  // Returns the updated list, so an append/remove in the same event starts from
  // the captured bindings instead of the pre-update state. A tab showing another
  // page is not displaying the chat session, so it keeps its own binding.
  const captureSession = useCallback((): DesktopTab[] => {
    const live = conversationIdRef.current;
    const tabs = tabsRef.current;
    // Split panes keep their own bindings; the single shell conversation must
    // never be written over them.
    if (isSplit(desktopTabs.getSnapshot().split)) return tabs;
    if (live === undefined) return tabs;
    const current = tabs.find((tab) => tab.id === activeIdRef.current);
    if (!current || current.page !== 'chat') return tabs;
    return setTabConversation(tabs, current.id, live);
  }, []);

  const restoreSession = useCallback((tab: DesktopTab) => {
    if (tab.page !== 'chat') return;
    if (tab.conversationId === null) onNewChatRef.current?.();
    else if (tab.conversationId) onSelectConversationRef.current?.(tab.conversationId);
  }, []);

  const select = useCallback(
    (tab: DesktopTab) => {
      const liveSplit = desktopTabs.getSnapshot().split;
      const inSplit = isSplit(liveSplit);
      // A non-chat page cannot live in a chat pane: leave split and show it.
      if (inSplit && tab.page !== 'chat') {
        desktopTabs.unsplit(tab.id);
        setActiveId(tab.id);
        onSelectTab(tab.page);
        return;
      }
      // A chat tab that is not already a pane opens in the focused pane.
      if (inSplit && tab.page === 'chat' && !panesOf(liveSplit).includes(tab.id)) {
        desktopTabs.assignFocusedPane(tab.id);
        onSelectTab('chat');
        return;
      }
      const same = tab.id === activeIdRef.current;
      if (!inSplit && !same) setTabs(captureSession());
      setActiveId(tab.id);
      onSelectTab(tab.page);
      if (!inSplit && !same) restoreSession(tab);
    },
    [captureSession, onSelectTab, restoreSession],
  );

  const close = useCallback(
    (id: string) => {
      const wasSplit = isSplit(desktopTabs.getSnapshot().split);
      const base = captureSession();
      const closing = base.find((tab) => tab.id === id);
      const result = removeTab(base, id, activeIdRef.current);
      if (result.tabs === base) return;
      if (closing?.page === 'browser') {
        emitBrowser({ action: 'close', id: browserViewId(id) });
      }
      setTabs(result.tabs);
      const nextSplit = desktopTabs.getSnapshot().split;
      if (wasSplit && isSplit(nextSplit)) {
        // The store repaired the layout and picked the pane to focus.
        setActiveId(nextSplit.focused);
        onSelectTab('chat');
        return;
      }
      if (wasSplit && !isSplit(nextSplit)) {
        // Closing one pane left a single chat: always restore the surviving
        // tab's own session, even when the closed tab was not the active one.
        const targetId = nextSplit.focused || result.activeId;
        const next = result.tabs.find((tab) => tab.id === targetId) ?? result.tabs.find((tab) => tab.id === result.activeId);
        setActiveId(targetId || result.activeId);
        if (next) {
          onSelectTab(next.page);
          restoreSession(next);
        }
        return;
      }
      if (result.activeId !== activeIdRef.current) {
        const next = result.tabs.find((tab) => tab.id === result.activeId);
        setActiveId(result.activeId);
        if (next) {
          onSelectTab(next.page);
          restoreSession(next);
        }
      }
    },
    [captureSession, onSelectTab, restoreSession],
  );

  const newTab = useCallback(() => {
    // A real new tab instance: it starts as a fresh Chat session (bound to
    // `null`, so no other tab's conversation is touched), and whatever page the
    // user opens next becomes that tab's page.
    const base = captureSession();
    const { tabs: next, tab } = appendTab(
      base,
      'chat',
      useSidebarConfigStore.getState().mode,
      null,
    );
    setTabs(next);
    setActiveId(tab.id);
    onSelectTab('chat');
    if (isSplit(desktopTabs.getSnapshot().split)) {
      // In split view `+` is "a fresh chat in the focused pane". The previous
      // pane's tab stays open with its own conversation and queue untouched.
      desktopTabs.assignFocusedPane(tab.id);
      return;
    }
    onNewChatRef.current?.();
  }, [captureSession, onSelectTab]);

  /**
   * Split from the tab you right-clicked in the direction you asked for: the
   * primary stays in place, the partner (explicit pick, multi-selection, next
   * chat tab, or a new fresh chat when none exists) lands on that side.
   */
  const splitWithPartner = useCallback(
    (
      primaryId: string,
      partnerId: string | null,
      side: Exclude<SplitSide, 'center'> | 'grid',
    ) => {
      // Bind the live chat to the active tab BEFORE splitting so the first
      // pane shows the chat on screen rather than a blank legacy binding.
      setTabs(captureSession());
      const live = desktopTabs.getSnapshot();
      const primary = live.tabs.find((tab) => tab.id === primaryId);
      if (!primary || primary.page !== 'chat') return;
      const mode = useSidebarConfigStore.getState().mode;
      // Splitting from a chat tab that is not currently a pane: put it in the
      // focused pane first so the new split is anchored on the clicked tab.
      if (isSplit(live.split) && !panesOf(live.split).includes(primaryId)) {
        desktopTabs.assignFocusedPane(primaryId);
      }
      if (side === 'grid') {
        const seeds = partnerId ? [primaryId, partnerId] : [primaryId];
        desktopTabs.split(seeds, 'grid', mode, primaryId);
      } else if (partnerId) {
        desktopTabs.moveTabToSide(partnerId, primaryId, side);
      } else {
        desktopTabs.splitPaneWithFreshChat(primaryId, side, mode);
      }
      setSelectedIds(new Set());
      selectionAnchorRef.current = null;
      setContextMenu(null);
      onSelectTab('chat');
    },
    [captureSession, onSelectTab],
  );

  const startSplit = useCallback(
    (side: Exclude<SplitSide, 'center'> | 'grid', primaryId?: string) => {
      const primary = primaryId ?? activeIdRef.current;
      const live = desktopTabs.getSnapshot();
      const selectedPartner = [...selectedIds].find((id) => id !== primary);
      const otherChat = live.tabs.find(
        (tab) => tab.page === 'chat' && tab.id !== primary,
      )?.id;
      splitWithPartner(primary, selectedPartner ?? otherChat ?? null, side);
    },
    [selectedIds, splitWithPartner],
  );

  const labelFor = useCallback(
    (tab: AppTab) => {
      const key = navLabelKey(tab);
      return key ? t(key) : metaFor(tab).label;
    },
    [t],
  );

  // Keyboard reorder for the active tab: Ctrl/Cmd+Shift+Home/End jump to an
  // edge, Ctrl/Cmd+Shift+PageUp/PageDown (or ←/→) step one slot. Skipped while
  // typing or behind a modal, exactly like every other chord.
  useEffect(() => {
    if (!desktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return;
      if (!canHandleKeyboardEvent(event)) return;
      let next: DesktopTab[] | null = null;
      switch (event.key) {
        case 'Home':
          next = moveTabToEdge(tabs, activeId, 'first');
          break;
        case 'End':
          next = moveTabToEdge(tabs, activeId, 'last');
          break;
        case 'PageUp':
        case 'ArrowLeft':
          next = moveTabBy(tabs, activeId, -1);
          break;
        case 'PageDown':
        case 'ArrowRight':
          next = moveTabBy(tabs, activeId, 1);
          break;
      }
      if (!next || next === tabs) return;
      event.preventDefault();
      setTabs(next);
      requestAnimationFrame(() => {
        tabListRef.current
          ?.querySelector('[role="tab"][aria-selected="true"]')
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [desktop, tabs, activeId]);

  // Tab management chords: new agent tab, new tab, close, cycle and jump by
  // position. Desktop-only (this component only mounts in the native shell), so
  // Ctrl/Cmd+N/T/W are free; the WebView guard leaves them alone. The browser
  // reserves most of these, which is why they never lived here before.
  useEffect(() => {
    if (!desktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const command = desktopTabCommand(event);
      // These are modified app chords, not typed characters, so they work with
      // the composer focused too. A modal still owns the keyboard.
      if (!command || !isKeyboardEventAvailable(event) || hasBlockingKeyboardDialog()) return;
      if (useKeyboardShortcutsStore.getState().helpOpen) return;
      event.preventDefault();
      switch (command.type) {
        case 'new-tab':
        case 'new-agent-tab':
          newTab();
          break;
        case 'close':
          close(activeId);
          break;
        case 'next':
        case 'previous': {
          const target = cycleTab(tabs, activeId, command.type === 'next' ? 1 : -1);
          if (target) select(target);
          break;
        }
        case 'select': {
          const target = tabAtPosition(tabs, command.index);
          if (target) select(target);
          break;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeId, close, desktop, newTab, select, tabs]);

  // Slide every tab that changed slot after a reorder (pointer drag OR the
  // keyboard chords). Runs before paint, so there is no flash of the new order.
  useLayoutEffect(() => {
    const before = flipRectsRef.current;
    flipRectsRef.current = null;
    if (!before) return;
    const strip = tabListRef.current;
    if (!strip) return;
    strip.querySelectorAll<HTMLElement>('[data-tab-id]').forEach((el) => {
      const id = el.dataset.tabId;
      const prev = id ? before.get(id) : undefined;
      if (!id || !prev) return;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      if (Math.abs(dx) < 0.5 || typeof el.animate !== 'function') return;
      // Cancel a still-running slide so two transforms never stack.
      flipAnimationsRef.current.get(id)?.cancel();
      const animation = el.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }],
        { duration: 170, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      );
      flipAnimationsRef.current.set(id, animation);
      animation.onfinish = () => {
        if (flipAnimationsRef.current.get(id) === animation) {
          flipAnimationsRef.current.delete(id);
        }
      };
    });
  }, [tabs]);

  // The strip is a horizontal scroller once the compressed tabs hit their
  // minimum width. Keep the tab in front reachable when a switch or a new tab
  // would otherwise land outside the visible slice.
  useEffect(() => {
    if (!desktop) return;
    tabListRef.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [desktop, activeId, tabs.length]);

  // Escape closes the tab context menu. Declared BEFORE the `!desktop` early
  // return: a hook after a conditional return makes React see a different hook
  // count once the desktop shell mounts (minified React error #310).
  useEffect(() => {
    if (!contextMenu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [contextMenu]);

  if (!desktop) return null;

  // Past ten open tabs the strip is full on any normal window, so switch to a
  // denser layout and let the tabs compress (down to a readable minimum) before
  // the row falls back to horizontal scrolling. Without this every tab stayed
  // at its full 220px and the last ones were pushed out of view.
  const dense = tabs.length > 10;
  const contextTab = contextMenu ? tabs.find((tab) => tab.id === contextMenu.tabId) : undefined;
  const contextTitle = contextTab
    ? conversations?.find((item) => item.id === contextTab.conversationId)?.title?.trim()
      || labelFor(contextTab.page)
    : '';
  const contextIsChat = contextTab?.page === 'chat';
  const contextInSplit = Boolean(contextTab && isSplit(split) && panesOf(split).includes(contextTab.id));
  const splitCandidates = contextTab
    ? tabs.filter((tab) => tab.page === 'chat' && tab.id !== contextTab.id)
    : [];

  return (
    <div
      data-be-drag=""
      className={cn(
        'desktop-tab-bar relative z-30 h-8 w-full shrink-0 select-none items-stretch',
        isMac ? 'pl-2' : 'pl-1',
        hidden ? 'hidden' : 'flex',
      )}
      onMouseDown={(event) => {
        if (event.button !== 0 || !isChromeTarget(event.target)) return;
        beginWindowDrag();
      }}
      onDoubleClick={(event) => {
        if (!isChromeTarget(event.target)) return;
        windowAction('toggle-maximize');
      }}
    >
      {isMac && (
        <MacTrafficLights
          onAction={(action) => windowAction(action)}
        />
      )}
      {/* Offered whenever the menu is NOT visible — hidden (Ctrl+B) or focus
          mode (Ctrl+Alt+X) — so there is always a way back. An open sidebar
          hides itself with its own header chevron, so two toggles never sit
          side by side. */}
      {!sidebarVisible && (
        <button
          type="button"
          data-be-no-drag=""
          onClick={toggleSidebar}
          aria-label="Show sidebar"
          aria-pressed={!sidebarVisible}
          title="Show sidebar (Ctrl+B)"
          className="mr-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-white/[0.06] hover:text-foreground focus-visible:ring-1 focus-visible:ring-white/20"
        >
          <PanelLeft size={15} />
        </button>
      )}
      <div
        ref={tabListRef}
        role="tablist"
        aria-label="Open tabs"
        className={cn(
          'flex min-w-0 flex-1 items-center overflow-x-auto scrollbar-hide py-0.5 pr-1',
          dense ? 'gap-0.5' : 'gap-1',
        )}
      >
        {tabs.map((tab) => {
          const meta = metaFor(tab.page);
          const Icon = meta.icon;
          const active = tab.id === activeId;
          // A Chat tab is named after the session it holds, so multiple chat
          // tabs (the whole point of instances) are tellable apart.
          const sessionTitle =
            tab.page === 'chat' && tab.conversationId
              ? conversations?.find((item) => item.id === tab.conversationId)?.title
              : undefined;
          const browserTitle = tab.page === 'browser' ? tab.browserTitle?.trim() : undefined;
          const label = sessionTitle?.trim() || browserTitle || labelFor(tab.page);
          // Busy = this tab's conversation has a live chat run OR a working
          // `/goal` turn. Goal work is invisible to the run manager, so without
          // the second source a `/goal` tab never showed that it was running.
          const sessionId = tab.page === 'chat' ? tab.conversationId : undefined;
          const working = Boolean(
            sessionId &&
              (runningConversationIds.includes(sessionId) ||
                workingGoalSessionIds.includes(sessionId)),
          );
          const inSplitPane = isSplit(split) && panesOf(split).includes(tab.id);
          const selectedForSplit = selectedIds.has(tab.id);
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              data-be-no-drag=""
              data-tab-id={tab.id}
              data-tab-page={tab.page}
              title={`${label}${inSplitPane ? ' — in split view' : ''} — Ctrl/Cmd-click to select for split, drag to reorder`}
              onClick={(event) => {
                // A completed drag already moved the tab; do not also activate it.
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                if (event.ctrlKey || event.metaKey) {
                  event.preventDefault();
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(tab.id)) next.delete(tab.id);
                    else next.add(tab.id);
                    return next;
                  });
                  selectionAnchorRef.current = tab.id;
                  return;
                }
                if (event.shiftKey && selectionAnchorRef.current) {
                  event.preventDefault();
                  const ids = tabs.map((item) => item.id);
                  const from = ids.indexOf(selectionAnchorRef.current);
                  const to = ids.indexOf(tab.id);
                  if (from !== -1 && to !== -1) {
                    const [lo, hi] = from < to ? [from, to] : [to, from];
                    setSelectedIds(new Set(ids.slice(lo, hi + 1)));
                  }
                  return;
                }
                if (selectedIds.size > 0) setSelectedIds(new Set());
                select(tab);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setContextMenu({ tabId: tab.id, x: event.clientX, y: event.clientY });
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  select(tab);
                }
              }}
              onAuxClick={(event) => {
                if (event.button === 1) close(tab.id);
              }}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.pointerType === 'touch') return;
                // The close control and other buttons keep their own behaviour.
                if ((event.target as HTMLElement).closest('button')) return;
                pointerDragRef.current = {
                  id: tab.id,
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                  active: false,
                };
              }}
              onPointerMove={(event) => {
                const drag = pointerDragRef.current;
                if (!drag || drag.id !== tab.id || drag.pointerId !== event.pointerId) return;
                if (!drag.active) {
                  const dx = event.clientX - drag.startX;
                  const dy = event.clientY - drag.startY;
                  if (dx * dx + dy * dy < 25) return; // 5px dead zone
                  drag.active = true;
                  suppressClickRef.current = true;
                  setDragging(tab.id);
                  setDragCursor(true);
                  // Only chat tabs can split; other pages stay single-instance
                  // and drag as strip reorder only (no misleading split preview).
                  if (tab.page === 'chat') {
                    dragSession.start({ kind: 'tab', tabId: tab.id, label }, event.clientX, event.clientY);
                  }
                  try {
                    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
                  } catch {
                    /* capture is a nicety; moves still arrive on the element */
                  }
                }
                event.preventDefault();
                if (tab.page === 'chat') {
                  dragSession.move(event.clientX, event.clientY);
                  // Over a chat pane: the drop preview owns the drag; leave the
                  // strip order untouched so a split does not also reorder tabs.
                  if (dragSession.getSnapshot().target) return;
                }
                const strip = tabListRef.current;
                if (!strip) return;
                // Edge auto-scroll: dragging past either end of a long strip
                // keeps the destination visible.
                const box = strip.getBoundingClientRect();
                const edge = 28;
                if (event.clientX < box.left + edge) {
                  strip.scrollLeft = Math.max(0, strip.scrollLeft - 14);
                } else if (event.clientX > box.right - edge) {
                  strip.scrollLeft += 14;
                }
                // Stable insertion boundary: cross the MIDPOINT of a neighbour
                // to move past it. Hit-testing the raw hovered tab oscillates
                // when the strip reflows under the cursor; midpoints do not.
                const els = Array.from(strip.querySelectorAll<HTMLElement>('[data-tab-id]'));
                let boundary = tabs.length;
                for (let i = 0; i < els.length; i += 1) {
                  const rect = els[i].getBoundingClientRect();
                  if (event.clientX < rect.left + rect.width / 2) {
                    boundary = i;
                    break;
                  }
                }
                const from = tabs.findIndex((item) => item.id === drag.id);
                if (from === -1) return;
                const insertAt = boundary > from ? boundary - 1 : boundary;
                if (insertAt === from) return;
                // Snapshot before the reorder so the layout effect can slide
                // every displaced tab from its old slot to the new one.
                captureTabRects();
                const next = [...tabs];
                const [moved] = next.splice(from, 1);
                next.splice(insertAt, 0, moved);
                setTabs(next);
              }}
              onPointerUp={(event) => {
                const drag = pointerDragRef.current;
                if (!drag || drag.id !== tab.id) return;
                pointerDragRef.current = null;
                if (drag.active) {
                  if (tab.page === 'chat') dragSession.finish();
                  try {
                    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
                  } catch {
                    /* already released */
                  }
                  setDragging(null);
                  setDragCursor(false);
                  // The click that follows this pointerup must be ignored; clear
                  // the flag right after in case no click is dispatched at all.
                  window.setTimeout(() => {
                    suppressClickRef.current = false;
                  }, 0);
                }
              }}
              onPointerCancel={() => {
                pointerDragRef.current = null;
                dragSession.cancel();
                setDragging(null);
                setDragCursor(false);
                suppressClickRef.current = false;
              }}
              className={cn(
                // Equal-width tabs: `flex-1 basis-0` makes every tab share the
                // strip evenly instead of sizing to its label, so a long session
                // title never produces a fat tab beside a thin one. The cap keeps
                // a couple of tabs from stretching across the whole window, and
                // the per-mode min-width makes the row scroll once the tabs can
                // no longer all fit (each additional tab narrows the rest).
                'group/tab flex h-7 max-w-[180px] flex-1 basis-0 items-center gap-1.5 rounded-md text-[11.5px] font-medium outline-none transition-[color,background-color,box-shadow,opacity] duration-150 focus-visible:ring-1 focus-visible:ring-white/20',
                dense ? 'min-w-[64px] pl-2 pr-1.5' : 'min-w-[88px] pl-2.5 pr-1.5',
                dragging === tab.id &&
                  'z-10 bg-white/[0.10] text-foreground opacity-80 shadow-[0_6px_18px_rgba(0,0,0,0.45)] ring-1 ring-white/15',
                active
                  ? 'bg-white/[0.08] text-foreground shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]'
                  : 'text-muted-foreground hover:bg-white/[0.04] hover:text-foreground',
                selectedForSplit && 'bg-primary/10 text-foreground ring-1 ring-inset ring-primary/55',
                working && 'tab-working',
              )}
            >
              {working ? (
                <span
                  className="flex shrink-0 items-center justify-center"
                  role="status"
                  title={t('autonomy.working')}
                  aria-label={t('autonomy.working')}
                >
                  {/* The moving plus/X dot grid replaces the page icon while the
                      tab's run is live — motion is the signal, not a badge. */}
                  <DotGrid size={11} className="text-foreground/80" />
                </span>
              ) : (
                <Icon size={12} className="shrink-0 opacity-80" />
              )}
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {inSplitPane && (
                <span
                  aria-hidden
                  title="Shown in split view"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary/75"
                />
              )}
              <button
                type="button"
                aria-label={`Close ${label}`}
                title="Close tab"
                onClick={(event) => {
                  event.stopPropagation();
                  close(tab.id);
                }}
                className={cn(
                  // Keep the close control clear of the label and anchored to the
                  // tab's right edge: the label takes the free space, so the X is
                  // an end-stop instead of trailing the title text.
                  'grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground/60 transition-colors hover:bg-white/10 hover:text-foreground',
                  active ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100',
                )}
              >
                <X size={10} />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          data-be-no-drag=""
          onClick={newTab}
          aria-label="New tab"
          title="New tab"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground outline-none focus-visible:ring-1 focus-visible:ring-white/20"
        >
          <Plus size={13} />
        </button>
      </div>

      <div data-be-no-drag="" className="flex shrink-0 items-center gap-0.5 pr-0.5">
        <WorkbenchButton />
        <UpdateButton />
        {/* No separate terminal button: the Workbench launcher owns the
            Terminal view, and Ctrl/Cmd + ` still opens it directly. Order is
            fixed so the bell never shifts. */}
        <NotificationCenter />
        {/* macOS draws its traffic lights at the left of the strip instead. */}
        {!isMac && (
          <>
            <button
              type="button"
              aria-label="Minimize window"
              title="Minimize"
              onClick={() => windowAction('minimize')}
              className="grid h-8 w-8 place-items-center rounded-none border border-transparent text-muted-foreground transition-colors hover:border-white/10 hover:bg-white/[0.08] hover:text-foreground"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label="Maximize or restore window"
              title="Maximize / restore"
              onClick={() => windowAction('toggle-maximize')}
              className="grid h-8 w-8 place-items-center rounded-none border border-transparent text-muted-foreground transition-colors hover:border-white/10 hover:bg-white/[0.08] hover:text-foreground"
            >
              <Square size={10} />
            </button>
            <button
              type="button"
              aria-label="Close window"
              title="Close"
              onClick={() => windowAction('close')}
              className="grid h-8 w-8 place-items-center rounded-none border border-transparent text-muted-foreground transition-colors hover:border-[#e81123] hover:bg-[#e81123] hover:text-white"
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>

      {contextMenu && contextTab && createPortal(
        <div
          className="fixed inset-0 z-[200]"
          onMouseDown={() => setContextMenu(null)}
          onContextMenu={(event) => { event.preventDefault(); setContextMenu(null); }}
        >
          <div
            className="glass-card-strong fixed min-w-[200px] overflow-hidden rounded-lg border border-white/10 p-1 shadow-2xl"
            style={{
              left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 216)),
              top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 250)),
            }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="px-2.5 pb-1.5 pt-1 text-[10.5px] uppercase tracking-wide text-muted-foreground/80">
              {contextTitle}
            </div>
            {contextIsChat ? (
              <>
                <button
                  type="button"
                  onClick={() => startSplit('right', contextTab.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-white/[0.07]"
                >
                  <Columns3 size={13} /> Split right
                </button>
                <button
                  type="button"
                  onClick={() => startSplit('bottom', contextTab.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-white/[0.07]"
                >
                  <Rows3 size={13} /> Split down
                </button>
                <button
                  type="button"
                  onClick={() => startSplit('grid', contextTab.id)}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-white/[0.07]"
                >
                  <Grid2x2 size={13} /> Grid (up to 4)
                </button>
                <div className="my-1 h-px bg-white/10" />
                <div className="px-2.5 pb-1 pt-1 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                  Split with…
                </div>
                <div className="max-h-44 overflow-y-auto">
                  {splitCandidates.length === 0 && (
                    <div className="px-2.5 pb-1 text-[11px] text-muted-foreground">No other chat tabs</div>
                  )}
                  {splitCandidates.map((candidate) => {
                    const candidateTitle =
                      (candidate.conversationId
                        ? conversations?.find((item) => item.id === candidate.conversationId)?.title?.trim()
                        : '') || labelFor(candidate.page);
                    return (
                      <div
                        key={candidate.id}
                        className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] text-foreground hover:bg-white/[0.05]"
                      >
                        <span className="min-w-0 flex-1 truncate">{candidateTitle}</span>
                        <button
                          type="button"
                          title="Split right with this tab"
                          aria-label={`Split right with ${candidateTitle}`}
                          onClick={() => splitWithPartner(contextTab.id, candidate.id, 'right')}
                          className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        >
                          <Columns3 size={11} />
                        </button>
                        <button
                          type="button"
                          title="Split down with this tab"
                          aria-label={`Split down with ${candidateTitle}`}
                          onClick={() => splitWithPartner(contextTab.id, candidate.id, 'bottom')}
                          className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        >
                          <Rows3 size={11} />
                        </button>
                      </div>
                    );
                  })}
                  <div className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] text-muted-foreground hover:bg-white/[0.05]">
                    <span className="min-w-0 flex-1 truncate">New chat tab</span>
                    <button
                      type="button"
                      title="Split right with a new chat"
                      aria-label="Split right with a new chat"
                      onClick={() => splitWithPartner(contextTab.id, null, 'right')}
                      className="grid h-5 w-5 place-items-center rounded hover:bg-white/10 hover:text-foreground"
                    >
                      <Columns3 size={11} />
                    </button>
                    <button
                      type="button"
                      title="Split down with a new chat"
                      aria-label="Split down with a new chat"
                      onClick={() => splitWithPartner(contextTab.id, null, 'bottom')}
                      className="grid h-5 w-5 place-items-center rounded hover:bg-white/10 hover:text-foreground"
                    >
                      <Rows3 size={11} />
                    </button>
                  </div>
                </div>
                {(contextInSplit || isSplit(split)) && <div className="my-1 h-px bg-white/10" />}
                {contextInSplit && (
                  <button
                    type="button"
                    onClick={() => { desktopTabs.removePane(contextTab.id); setContextMenu(null); }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-white/[0.07]"
                  >
                    <X size={12} /> Remove from split
                  </button>
                )}
                {isSplit(split) && (
                  <button
                    type="button"
                    onClick={() => { desktopTabs.unsplit(contextTab.id); setContextMenu(null); }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-white/[0.07]"
                  >
                    <Square size={11} /> Single view
                  </button>
                )}
              </>
            ) : (
              <div className="px-2.5 pb-2 pt-1 text-[11px] text-muted-foreground">
                Split view is available for Chat tabs.
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Workbench launcher toggle, in the title bar. Opens the right sidebar on its
 * menu; Ctrl+Alt+B is the keyboard equivalent. The icon points right in both
 * states — only its colour marks "open".
 */
function WorkbenchButton() {
  const open = useWorkbenchStore((s) => s.open);
  const toggle = useWorkbenchStore((s) => s.toggle);
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle Workbench"
      aria-pressed={open}
      title="Workbench (Ctrl+Alt+B)"
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground',
        open && 'text-primary',
      )}
    >
      <PanelRight size={14} className="-scale-x-100" />
    </button>
  );
}

