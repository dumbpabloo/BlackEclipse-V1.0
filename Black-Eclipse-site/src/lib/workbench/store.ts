'use client';

// ── Workbench store ──────────────────────────────────────────────────────────
// The ONE right-side surface of the shell. It is a real docked column inside
// the main column, below the tab header (never a floating window). Everything
// that opens it — the title-bar button, the Ctrl+Alt+B chord, a view request
// from another component — reads and writes THIS store, so the panel can never
// disagree with its own chrome.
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
  | 'tasks';

export type WorkbenchContent = Exclude<WorkbenchView, 'launcher'>;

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
];

function isView(value: unknown): value is WorkbenchView {
  return typeof value === 'string' && (ALL_VIEWS as readonly string[]).includes(value);
}

function clampWidth(value: number): number {
  return Math.min(WORKBENCH_MAX_WIDTH, Math.max(WORKBENCH_MIN_WIDTH, Math.round(value)));
}

interface PersistedWorkbench {
  open: boolean;
  view: WorkbenchView;
  width: number;
}

function readPersisted(): PersistedWorkbench {
  const fallback: PersistedWorkbench = {
    open: false,
    view: 'launcher',
    width: WORKBENCH_DEFAULT_WIDTH,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkbench>;
    return {
      open: parsed.open === true,
      view: isView(parsed.view) ? parsed.view : 'launcher',
      width: typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? clampWidth(parsed.width)
        : WORKBENCH_DEFAULT_WIDTH,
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
  hydrated: boolean;
  hydrate: () => void;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** Open the panel on a content view (or return to the launcher). */
  openView: (view: WorkbenchView) => void;
  back: () => void;
  setWidth: (width: number) => void;
}

export const useWorkbenchStore = create<WorkbenchStore>((set, get) => {
  const persist = () => {
    const { open, view, width } = get();
    writePersisted({ open, view, width });
  };

  return {
    open: false,
    view: 'launcher',
    lastContent: 'review',
    width: WORKBENCH_DEFAULT_WIDTH,
    hydrated: false,

    hydrate: () => {
      if (get().hydrated) return;
      const persisted = readPersisted();
      set({
        open: persisted.open,
        view: persisted.view,
        lastContent: persisted.view === 'launcher' ? 'review' : persisted.view,
        width: persisted.width,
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
      set((state) => ({
        open: true,
        view,
        lastContent: view === 'launcher' ? state.lastContent : view,
      }));
      persist();
    },

    back: () => {
      set({ view: 'launcher' });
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
