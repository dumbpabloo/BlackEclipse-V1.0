// ── Desktop split layout (pure) ───────────────────────────────────────────────
// A desktop TAB is a document; a PANE is a viewport onto one tab. This module
// owns the open/close/focus/reflow rules for the pane layout so the React
// surface (`desktop-tab-bar.tsx`, `ChatSplitHost`) and its tests share one
// definition. Framework-free on purpose, exactly like `tabs.ts`.
//
// v1 splits CHAT tabs only. Other pages use single-instance global stores and
// must not be mounted twice; `reconcileSplit` demotes any non-chat pane.

import type { DesktopTab } from './tabs';

export const SPLIT_STORAGE_KEY = 'be_desktop_split_v1';

export type SplitKind = 'single' | 'columns' | 'rows' | 'grid';

export interface SplitRatios {
  /** Percent width of column 0 / column 1. Sums to 100. */
  cols: [number, number];
  /** Percent height of row 0 / row 1. Sums to 100. */
  rows: [number, number];
}

export interface SplitState {
  kind: SplitKind;
  /** Desktop tab ids, in visual order. 1 for single, 2..4 otherwise. */
  panes: string[];
  /** The pane that owns focus (a tab id). */
  focused: string;
  ratios: SplitRatios;
}

export const DEFAULT_RATIOS: SplitRatios = {
  cols: [50, 50],
  rows: [50, 50],
};

/** How many panes a layout can show. */
export function paneCapacity(kind: SplitKind): number {
  switch (kind) {
    case 'columns':
    case 'rows':
      return 2;
    case 'grid':
      return 4;
    default:
      return 1;
  }
}

export function singleLayout(tabId: string): SplitState {
  return {
    kind: 'single',
    panes: tabId ? [tabId] : [],
    focused: tabId,
    ratios: DEFAULT_RATIOS,
  };
}

function clampRatio(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(90, Math.max(10, Math.round(n)));
}

function normalizedRatios(input?: Partial<SplitRatios> | null): SplitRatios {
  const cols0 = clampRatio(input?.cols?.[0], DEFAULT_RATIOS.cols[0]);
  const rows0 = clampRatio(input?.rows?.[0], DEFAULT_RATIOS.rows[0]);
  return {
    cols: [cols0, 100 - cols0],
    rows: [rows0, 100 - rows0],
  };
}

/**
 * Build a layout from a requested kind + pane ids. Duplicate ids are dropped,
 * panes are capped to the kind's capacity, and fewer than two panes collapses
 * to `single` (there is nothing to split).
 */
export function normalizeSplit(
  kind: SplitKind,
  paneIds: readonly string[],
  focused: string,
  ratios?: Partial<SplitRatios> | null,
): SplitState {
  if (kind === 'single') return singleLayout(focused || paneIds[0] || '');
  const seen = new Set<string>();
  const panes: string[] = [];
  for (const id of paneIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    panes.push(id);
    if (panes.length >= paneCapacity(kind)) break;
  }
  if (panes.length < 2) {
    return singleLayout(focused && seen.has(focused) ? focused : panes[0] ?? '');
  }
  return {
    kind,
    panes,
    focused: panes.includes(focused) ? focused : panes[0],
    ratios: normalizedRatios(ratios),
  };
}

/** Move focus to a pane. Focus outside the layout is ignored. */
export function focusPane(layout: SplitState, tabId: string): SplitState {
  if (!tabId || !layout.panes.includes(tabId) || layout.focused === tabId) return layout;
  return { ...layout, focused: tabId };
}

/**
 * Keep a layout consistent with the live tab list. Removed/non-chat tabs leave
 * the layout, a collapsed layout becomes `single`, and focus is repaired.
 * `activeId` is the strip's active tab, used as the single-view fallback.
 */
export function reconcileSplit(
  layout: SplitState,
  tabs: readonly DesktopTab[],
  activeId: string,
): SplitState {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const chatIds = tabs.filter((tab) => tab.page === 'chat').map((tab) => tab.id);
  if (layout.kind === 'single') {
    const id = byId.has(activeId) ? activeId : chatIds[0] ?? tabs[0]?.id ?? '';
    return singleLayout(id);
  }
  const panes = layout.panes.filter((id) => byId.get(id)?.page === 'chat');
  const focused = panes.includes(layout.focused)
    ? layout.focused
    : panes.includes(activeId)
      ? activeId
      : panes[0] ?? '';
  return normalizeSplit(layout.kind, panes, focused, layout.ratios);
}

/**
 * Which tab ids a split should show. Explicit selection wins (in strip order);
 * remaining slots fill from other CHAT tabs in strip order. Returns null when
 * fewer than two chat tabs exist — the caller may create a fresh tab first.
 */
export function splitSelection(
  tabs: readonly DesktopTab[],
  selectedIds: readonly string[],
  kind: SplitKind,
): string[] | null {
  const selected = new Set(selectedIds);
  const chat = tabs.filter((tab) => tab.page === 'chat');
  const picks: string[] = [];
  for (const tab of chat) {
    if (selected.has(tab.id)) picks.push(tab.id);
    if (picks.length >= paneCapacity(kind)) break;
  }
  for (const tab of chat) {
    if (picks.length >= paneCapacity(kind)) break;
    if (!picks.includes(tab.id)) picks.push(tab.id);
  }
  return picks.length >= 2 ? picks : null;
}

/** Apply a new pane-tab assignment for the focused pane (replaces its view). */
export function assignFocusedPane(
  layout: SplitState,
  tabs: readonly DesktopTab[],
  tabId: string,
): SplitState {
  const tab = tabs.find((item) => item.id === tabId);
  if (!tab || tab.page !== 'chat') return layout;
  if (layout.kind === 'single') return singleLayout(tabId);
  if (layout.panes.includes(tabId)) return focusPane(layout, tabId);
  const index = Math.max(0, layout.panes.indexOf(layout.focused));
  const panes = [...layout.panes];
  panes[index] = tabId;
  // If the incoming tab was the sole entry elsewhere, the replacement is enough.
  const deduped = panes.filter((id, i) => panes.indexOf(id) === i);
  return normalizeSplit(layout.kind, deduped, tabId, layout.ratios);
}

/** Remove one pane from the layout (its tab stays open). */
export function removePane(layout: SplitState, tabId: string): SplitState {
  if (layout.kind === 'single') return layout;
  const panes = layout.panes.filter((id) => id !== tabId);
  if (panes.length < 2) return singleLayout(panes[0] ?? layout.focused);
  return normalizeSplit(layout.kind, panes, layout.focused, layout.ratios);
}

/** Resize a splitter. Ratios are percentages, clamped so a pane stays usable. */
export function resizeSplit(
  layout: SplitState,
  axis: 'cols' | 'rows',
  first: number,
): SplitState {
  const a = clampRatio(first, layout.ratios[axis][0]);
  return {
    ...layout,
    ratios: {
      ...layout.ratios,
      [axis]: [a, 100 - a],
    },
  };
}

/** Recover a stored layout, dropping panes whose tabs no longer exist. */
export function parseStoredSplit(
  raw: string | null,
  tabs: readonly DesktopTab[],
  activeId: string,
): SplitState {
  const fallback = singleLayout(activeId || tabs[0]?.id || '');
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const candidate = parsed as {
      kind?: unknown;
      panes?: unknown;
      focused?: unknown;
      ratios?: Partial<SplitRatios>;
    };
    const kind = candidate.kind;
    if (kind !== 'single' && kind !== 'columns' && kind !== 'rows' && kind !== 'grid') {
      return fallback;
    }
    const paneIds = Array.isArray(candidate.panes)
      ? candidate.panes.filter((id): id is string => typeof id === 'string')
      : [];
    const focused = typeof candidate.focused === 'string' ? candidate.focused : activeId;
    const layout = normalizeSplit(kind, paneIds, focused, candidate.ratios);
    return reconcileSplit(layout, tabs, activeId);
  } catch {
    return fallback;
  }
}

export function readStoredSplit(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(SPLIT_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveStoredSplit(layout: SplitState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SPLIT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Quota / private mode: split view still works for this session.
  }
}
