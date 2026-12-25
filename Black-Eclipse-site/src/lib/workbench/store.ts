'use client';

// ── Workbench store ──────────────────────────────────────────────────────────
// The ONE right-side surface of the shell. It is a real docked column inside
// the main column, below the tab header (never a floating window). It now owns
// a tab strip of open tools and report artifacts, so reports open inside the
// sidebar like any other workbench view instead of in a separate dock.
//
// Presentation-only: it owns no agent logic and never talks to the runtime.

import { useEffect } from 'react';
import { create } from 'zustand';

export type WorkbenchView =
  | 'launcher'
  | 'notebook'
  | 'review'
  | 'terminal'
  | 'files'
  | 'browser'
  | 'side-question'
  | 'plugins'
  | 'tasks'
  | 'report';

/** A real workbench tool/content view (reports are tabs, not a launcher tool). */
export type WorkbenchContent = Exclude<WorkbenchView, 'launcher' | 'report'>;

export type WorkbenchTab =
  | { id: WorkbenchContent; kind: 'view'; view: WorkbenchContent }
  | { id: string; kind: 'report'; artifactId: string; title: string };

const STORAGE_KEY = 'be_workbench_v1';
export const WORKBENCH_MIN_WIDTH = 320;
export const WORKBENCH_MAX_WIDTH = 760;
export const WORKBENCH_DEFAULT_WIDTH = 400;

const ALL_VIEWS: readonly WorkbenchView[] = [
  'launcher',
  'notebook',
  'review',
  'terminal',
  'files',
  'browser',
  'side-question',
  'plugins',
  'tasks',
  'report',
];

const ALL_CONTENTS: readonly WorkbenchContent[] = [
  'notebook',
  'review',
  'terminal',
  'files',
  'browser',
  'side-question',
  'plugins',
  'tasks',
];

function isView(value: unknown): value is WorkbenchView {
  return typeof value === 'string' && (ALL_VIEWS as readonly string[]).includes(value);
}

function isContent(value: unknown): value is WorkbenchContent {
  return typeof value === 'string' && (ALL_CONTENTS as readonly string[]).includes(value);
}

function isTab(value: unknown): value is WorkbenchTab {
  if (!value || typeof value !== 'object') return false;
  const tab = value as Record<string, unknown>;
  if (tab.kind === 'view') {
    return isContent(tab.view) && tab.id === tab.view;
  }
  if (tab.kind === 'report') {
    return (
      typeof tab.artifactId === 'string' &&
      tab.artifactId.length > 0 &&
      typeof tab.title === 'string' &&
      typeof tab.id === 'string' &&
      tab.id.length > 0
    );
  }
  return false;
}

function clampWidth(value: number): number {
  return Math.min(WORKBENCH_MAX_WIDTH, Math.max(WORKBENCH_MIN_WIDTH, Math.round(value)));
}

interface PersistedWorkbench {
  open: boolean;
  view: WorkbenchView;
  width: number;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
}

function readPersisted(): PersistedWorkbench {
  const fallback: PersistedWorkbench = {
    open: false,
    view: 'launcher',
    width: WORKBENCH_DEFAULT_WIDTH,
    tabs: [],
    activeTabId: null,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkbench>;
    let tabs: WorkbenchTab[] = Array.isArray(parsed.tabs) ? parsed.tabs.filter(isTab) : [];
    // Migrate the old single-view preference into a tab.
    if (tabs.length === 0 && isContent(parsed.view)) {
      tabs = [{ id: parsed.view, kind: 'view', view: parsed.view }];
    }
    const activeTabId =
      typeof parsed.activeTabId === 'string' && tabs.some((tab) => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs.length > 0 && parsed.view !== 'launcher'
          ? tabs[tabs.length - 1]?.id ?? null
          : null;
    const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
    const view: WorkbenchView = activeTab
      ? activeTab.kind === 'report'
        ? 'report'
        : activeTab.view
      : 'launcher';
    return {
      open: parsed.open === true,
      view,
      width: typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? clampWidth(parsed.width)
        : WORKBENCH_DEFAULT_WIDTH,
      tabs,
      activeTabId,
    };
  } catch {
    return fallback;
  }
}

function writePersisted(state: PersistedWorkbench): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* private mode: in-memory only */
  }
}

interface WorkbenchStore {
  open: boolean;
  view: WorkbenchView;
  lastContent: WorkbenchContent;
  width: number;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  hydrated: boolean;
  hydrate: () => void;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** Open (or focus) a content view as a tab, or return to the launcher. */
  openView: (view: WorkbenchView) => void;
  /** Open (or focus) a report artifact as a tab inside the workbench. */
  openReport: (artifactId: string, title?: string) => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  back: () => void;
  setWidth: (width: number) => void;
}

export const useWorkbenchStore = create<WorkbenchStore>((set, get) => {
  const persist = () => {
    const { open, view, width, tabs, activeTabId } = get();
    writePersisted({ open, view, width, tabs, activeTabId });
  };

  return {
    open: false,
    view: 'launcher',
    lastContent: 'review',
    width: WORKBENCH_DEFAULT_WIDTH,
    tabs: [],
    activeTabId: null,
    hydrated: false,

    hydrate: () => {
      if (get().hydrated) return;
      const persisted = readPersisted();
      const activeTab = persisted.tabs.find((tab) => tab.id === persisted.activeTabId);
      const lastContent: WorkbenchContent =
        activeTab && activeTab.kind === 'view' ? activeTab.view : 'review';
      set({
        ...persisted,
        lastContent,
        hydrated: true,
      });
    },

    setOpen: (open) => {
      set({ open });
      persist();
    },

    toggle: () => {
      set((state) => ({ open: !state.open }));
      persist();
    },

    openView: (view) => {
      if (view === 'launcher') {
        set({ view: 'launcher', activeTabId: null });
        persist();
        return;
      }
      if (!isContent(view)) return;
      set((state) => {
        const exists = state.tabs.some((tab) => tab.kind === 'view' && tab.id === view);
        const tabs: WorkbenchTab[] = exists
          ? state.tabs
          : [...state.tabs, { id: view, kind: 'view', view }];
        return {
          open: true,
          tabs,
          activeTabId: view,
          view,
          lastContent: view,
        };
      });
      persist();
    },

    openReport: (artifactId, title) => {
      const id = (artifactId ?? '').trim();
      if (!id) return;
      const tabId = `report:${id}`;
      const label = title?.trim() || 'Report';
      set((state) => {
        const exists = state.tabs.some((tab) => tab.kind === 'report' && tab.artifactId === id);
        const tabs: WorkbenchTab[] = exists
          ? state.tabs.map((tab) =>
              tab.kind === 'report' && tab.artifactId === id ? { ...tab, title: label } : tab,
            )
          : [...state.tabs, { id: tabId, kind: 'report', artifactId: id, title: label }];
        return {
          open: true,
          tabs,
          activeTabId: tabId,
          view: 'report',
        };
      });
      persist();
    },

    activateTab: (id) => {
      set((state) => {
        const tab = state.tabs.find((item) => item.id === id);
        if (!tab) return state;
        return {
          open: true,
          activeTabId: tab.id,
          view: tab.kind === 'report' ? 'report' : tab.view,
          lastContent: tab.kind === 'view' ? tab.view : state.lastContent,
        };
      });
      persist();
    },

    closeTab: (id) => {
      set((state) => {
        const index = state.tabs.findIndex((tab) => tab.id === id);
        if (index < 0) return state;
        const tabs = state.tabs.filter((tab) => tab.id !== id);
        if (state.activeTabId !== id) return { tabs };
        const next = tabs[index] ?? tabs[index - 1] ?? null;
        return {
          tabs,
          activeTabId: next?.id ?? null,
          view: next ? (next.kind === 'report' ? 'report' : next.view) : 'launcher',
          lastContent: next && next.kind === 'view' ? next.view : state.lastContent,
        };
      });
      persist();
    },

    back: () => {
      set({ view: 'launcher', activeTabId: null });
      persist();
    },

    setWidth: (width) => {
      set({ width: clampWidth(width) });
      persist();
    },
  };
});

/** Hydrate the persisted panel preference once, after mount (no SSR mismatch). */
export function useHydrateWorkbench(): void {
  const hydrate = useWorkbenchStore((s) => s.hydrate);
  const hydrated = useWorkbenchStore((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) hydrate();
  }, [hydrated, hydrate]);
}
