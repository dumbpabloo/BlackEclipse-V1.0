// ── Desktop split layout (pure) ───────────────────────────────────────────────
// A desktop TAB is a document; a PANE is a viewport onto one tab. The layout is
// a binary TREE so any pane can be split on any side, recursively, and every
// divider owns its own size. This module owns open/focus/move/resize/reconcile
// rules so the React surfaces (`desktop-tab-bar.tsx`, `ChatSplitHost`) and the
// tests share one definition. Framework-free on purpose, like `tabs.ts`.
//
// v1 splits CHAT tabs only. Other pages use single-instance global stores and
// must not be mounted twice; `reconcileSplit` demotes any non-chat pane.

import type { DesktopTab } from './tabs';

export const SPLIT_STORAGE_KEY = 'be_desktop_split_v2';
export const LEGACY_SPLIT_STORAGE_KEY = 'be_desktop_split_v1';

/** Legacy layout kinds, kept for the v1 context menu + stored-layout migration. */
export type SplitKind = 'single' | 'columns' | 'rows' | 'grid';
export type SplitAxis = 'row' | 'column';
export type SplitSide = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface LeafNode {
  type: 'leaf';
  tabId: string;
}

export interface SplitNode {
  type: 'split';
  id: string;
  axis: SplitAxis;
  children: [LayoutNode, LayoutNode];
  /** Percent of the axis given to child 0 / child 1. Sums to 100. */
  sizes: [number, number];
}

export type LayoutNode = LeafNode | SplitNode;

export interface SplitState {
  root: LayoutNode | null;
  /** The tab id of the pane that owns focus. */
  focused: string;
}

let nodeSeq = 0;

function newNodeId(): string {
  nodeSeq += 1;
  return `sn_${Date.now().toString(36)}_${nodeSeq}`;
}

function leaf(tabId: string): LeafNode {
  return { type: 'leaf', tabId };
}

function splitNode(axis: SplitAxis, first: LayoutNode, second: LayoutNode, ratio = 50): SplitNode {
  const sizes = clampSizes(ratio);
  return { type: 'split', id: newNodeId(), axis, children: [first, second], sizes };
}

function clampPercent(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(90, Math.max(10, Math.round(n)));
}

function clampSizes(first: unknown): [number, number] {
  const a = clampPercent(first, 50);
  return [a, 100 - a];
}

export function isLeaf(node: LayoutNode): node is LeafNode {
  return node.type === 'leaf';
}

/** Tab ids visible in the layout, in visual order. */
export function leaves(node: LayoutNode | null | undefined): string[] {
  if (!node) return [];
  if (isLeaf(node)) return [node.tabId];
  return [...leaves(node.children[0]), ...leaves(node.children[1])];
}

export function panesOf(layout: SplitState): string[] {
  return leaves(layout.root);
}

/** True when the layout shows two or more panes. */
export function isSplit(layout: SplitState): boolean {
  return panesOf(layout).length >= 2;
}

/** How many panes a legacy layout kind can show. */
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
    root: tabId ? leaf(tabId) : null,
    focused: tabId,
  };
}

/** Build a legacy-kind tree from pane ids. Duplicates are dropped and panes are
 * capped to the kind's capacity; fewer than two panes collapses to `single`. */
export function normalizeSplit(
  kind: SplitKind,
  paneIds: readonly string[],
  focused: string,
  ratios?: { cols?: [number, number]; rows?: [number, number] } | null,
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
  const cols0 = clampPercent(ratios?.cols?.[0], 50);
  const rows0 = clampPercent(ratios?.rows?.[0], 50);
  let root: LayoutNode;
  if (kind === 'rows') {
    root = splitNode('column', leaf(panes[0]), leaf(panes[1]), rows0);
  } else if (kind === 'columns') {
    root = splitNode('row', leaf(panes[0]), leaf(panes[1]), cols0);
  } else if (panes.length === 4) {
    // 2×2: two columns, each stacked.
    root = splitNode(
      'row',
      splitNode('column', leaf(panes[0]), leaf(panes[1]), rows0),
      splitNode('column', leaf(panes[2]), leaf(panes[3]), rows0),
      cols0,
    );
  } else {
    // 3 panes: top row of two, bottom spanning.
    root = splitNode(
      'column',
      splitNode('row', leaf(panes[0]), leaf(panes[1]), cols0),
      leaf(panes[2]),
      rows0,
    );
  }
  return {
    root,
    focused: panes.includes(focused) ? focused : panes[0],
  };
}

/** Move focus to a pane. Focus outside the layout is ignored. */
export function focusPane(layout: SplitState, tabId: string): SplitState {
  if (!tabId || !panesOf(layout).includes(tabId) || layout.focused === tabId) return layout;
  return { ...layout, focused: tabId };
}

function mapNode(node: LayoutNode, fn: (node: LayoutNode) => LayoutNode): LayoutNode {
  const next = fn(node);
  if (!isLeaf(next)) {
    return {
      ...next,
      children: [mapNode(next.children[0], fn), mapNode(next.children[1], fn)],
    };
  }
  return next;
}

/** Replace the leaf showing `tabId`; returns null when the leaf was absent. */
function replaceLeafNode(node: LayoutNode, tabId: string, next: LayoutNode): LayoutNode {
  if (isLeaf(node)) return node.tabId === tabId ? next : node;
  return {
    ...node,
    children: [
      replaceLeafNode(node.children[0], tabId, next),
      replaceLeafNode(node.children[1], tabId, next),
    ],
  };
}

/** Remove the leaf showing `tabId`, collapsing now-single-child splits. */
function removeLeafNode(node: LayoutNode, tabId: string): LayoutNode | null {
  if (isLeaf(node)) return node.tabId === tabId ? null : node;
  const a = removeLeafNode(node.children[0], tabId);
  const b = removeLeafNode(node.children[1], tabId);
  if (!a) return b;
  if (!b) return a;
  if (a === node.children[0] && b === node.children[1]) return node;
  return { ...node, children: [a, b] };
}

/** True when the tree contains a leaf for `tabId`. */
function hasLeaf(node: LayoutNode | null, tabId: string): boolean {
  if (!node) return false;
  if (isLeaf(node)) return node.tabId === tabId;
  return hasLeaf(node.children[0], tabId) || hasLeaf(node.children[1], tabId);
}

/**
 * Split the pane showing `targetTabId` on `side`, putting `newTabId` in the new
 * pane. Returns the same layout when the target is missing or `newTabId` is
 * already visible (a tab can never be duplicated across panes).
 */
export function splitPane(
  layout: SplitState,
  targetTabId: string,
  side: Exclude<SplitSide, 'center'>,
  newTabId: string,
  ratio = 50,
): SplitState {
  if (!newTabId || targetTabId === newTabId) return layout;
  if (!hasLeaf(layout.root, targetTabId)) return layout;
  if (hasLeaf(layout.root, newTabId)) return layout;
  const horizontal = side === 'left' || side === 'right';
  const axis: SplitAxis = horizontal ? 'row' : 'column';
  const newNode = leaf(newTabId);
  const first = side === 'left' || side === 'top';
  const root = replaceLeafNode(
    layout.root as LayoutNode,
    targetTabId,
    splitNode(axis, first ? newNode : leaf(targetTabId), first ? leaf(targetTabId) : newNode, ratio),
  );
  return { root, focused: newTabId };
}

/** Replace the tab shown by one pane (its old tab stays open in the strip). */
export function replacePaneTab(layout: SplitState, targetTabId: string, newTabId: string): SplitState {
  if (!newTabId || !hasLeaf(layout.root, targetTabId)) return layout;
  if (targetTabId === newTabId) return focusPane(layout, targetTabId);
  if (hasLeaf(layout.root, newTabId)) {
    // Never duplicate: the incoming tab takes focus where it already lives.
    const stripped = removeLeafNode(layout.root as LayoutNode, targetTabId);
    return stripped
      ? { root: stripped, focused: newTabId }
      : singleLayout(newTabId);
  }
  const root = replaceLeafNode(layout.root as LayoutNode, targetTabId, leaf(newTabId));
  return { root, focused: newTabId };
}

/**
 * Move the tab `sourceTabId` into the `side` of pane `targetTabId`. When the
 * source tab is not yet a pane it simply fills the new split (the store may
 * call `splitPane` directly). Moving a pane removes its old slot first so the
 * pane count grows by at most one.
 */
export function moveTabToSide(
  layout: SplitState,
  sourceTabId: string,
  targetTabId: string,
  side: Exclude<SplitSide, 'center'>,
): SplitState {
  if (!sourceTabId || sourceTabId === targetTabId) return layout;
  if (!hasLeaf(layout.root, targetTabId)) return layout;
  if (hasLeaf(layout.root, sourceTabId)) {
    const stripped = removeLeafNode(layout.root as LayoutNode, sourceTabId);
    if (!stripped) return layout;
    // The target may have been the source's sibling that collapsed on removal.
    if (!hasLeaf(stripped, targetTabId)) {
      // Target vanished with its wrapper: fall back to splitting the remaining root.
      const root = splitNode(
        side === 'left' || side === 'right' ? 'row' : 'column',
        side === 'left' || side === 'top' ? leaf(sourceTabId) : stripped,
        side === 'left' || side === 'top' ? stripped : leaf(sourceTabId),
      );
      return { root, focused: sourceTabId };
    }
    const split = splitPane({ root: stripped, focused: layout.focused }, targetTabId, side, sourceTabId);
    return split;
  }
  return splitPane(layout, targetTabId, side, sourceTabId);
}

/** Move the tab `sourceTabId` into the pane `targetTabId` (center drop). */
export function moveTabIntoPane(
  layout: SplitState,
  sourceTabId: string,
  targetTabId: string,
): SplitState {
  if (!sourceTabId || !hasLeaf(layout.root, targetTabId)) return layout;
  if (sourceTabId === targetTabId) return focusPane(layout, targetTabId);
  if (hasLeaf(layout.root, sourceTabId)) {
    const stripped = removeLeafNode(layout.root as LayoutNode, sourceTabId);
    if (!stripped) return singleLayout(sourceTabId);
    if (!hasLeaf(stripped, targetTabId)) {
      // Source and target shared a collapsed wrapper: show the source there.
      return { root: stripped, focused: sourceTabId };
    }
    const root = replaceLeafNode(stripped, targetTabId, leaf(sourceTabId));
    return { root, focused: sourceTabId };
  }
  const root = replaceLeafNode(layout.root as LayoutNode, targetTabId, leaf(sourceTabId));
  return { root, focused: sourceTabId };
}

/** Resize one split node's divider. `first` is the percent for child 0. */
export function resizeSplitNode(layout: SplitState, nodeId: string, first: number): SplitState {
  const sizes = clampSizes(first);
  let changed = false;
  const root = layout.root
    ? mapNode(layout.root, (node) => {
        if (isLeaf(node) || node.id !== nodeId) return node;
        if (node.sizes[0] === sizes[0]) return node;
        changed = true;
        return { ...node, sizes };
      })
    : null;
  if (!changed || !root) return layout;
  return { ...layout, root };
}

/** Drop a pane from the layout (its tab stays open); 1 left → single. */
export function removePane(layout: SplitState, tabId: string): SplitState {
  const current = panesOf(layout);
  if (current.length <= 1) return layout;
  const root = removeLeafNode(layout.root as LayoutNode, tabId);
  if (!root) return singleLayout(layout.focused === tabId ? '' : layout.focused);
  const remaining = leaves(root);
  if (remaining.length < 2) return singleLayout(remaining[0] ?? layout.focused);
  const focused = tabId === layout.focused || !remaining.includes(layout.focused)
    ? remaining[0]
    : layout.focused;
  return { root, focused };
}

/** Apply a new pane-tab assignment for the focused pane (replaces its view). */
export function assignFocusedPane(
  layout: SplitState,
  tabs: readonly DesktopTab[],
  tabId: string,
): SplitState {
  const tab = tabs.find((item) => item.id === tabId);
  if (!tab || tab.page !== 'chat') return layout;
  if (!isSplit(layout)) return singleLayout(tabId);
  if (panesOf(layout).includes(tabId)) return focusPane(layout, tabId);
  return replacePaneTab(layout, layout.focused, tabId);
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
  const fallbackSingle = () => {
    const id = byId.has(activeId) ? activeId : chatIds[0] ?? tabs[0]?.id ?? '';
    return singleLayout(id);
  };
  if (!layout.root) return fallbackSingle();
  const current = panesOf(layout);
  if (current.length < 2) return fallbackSingle();
  // Prune leaves that are gone or no longer chat, collapsing as we go.
  let root: LayoutNode | null = layout.root;
  for (const id of current) {
    if (byId.get(id)?.page === 'chat') continue;
    root = root ? removeLeafNode(root, id) : null;
    if (!root) break;
  }
  if (!root) return fallbackSingle();
  const remaining = leaves(root);
  if (remaining.length < 2) return singleLayout(remaining[0] ?? fallbackSingle().focused);
  const focused = remaining.includes(layout.focused)
    ? layout.focused
    : remaining.includes(activeId)
      ? activeId
      : remaining[0];
  return { root, focused };
}

/**
 * Which tab ids a legacy split action should show. Explicit selection wins (in
 * strip order); remaining slots fill from other CHAT tabs in strip order.
 * Returns null when fewer than two chat tabs exist.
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

/** Build a tree from a stored v2 node after validating its shape. */
function parseNode(raw: unknown, seenIds: Set<string>, depth = 0): LayoutNode | null {
  if (!raw || typeof raw !== 'object' || depth > 16) return null;
  const candidate = raw as {
    type?: unknown;
    tabId?: unknown;
    id?: unknown;
    axis?: unknown;
    children?: unknown;
    sizes?: unknown;
  };
  if (candidate.type === 'leaf') {
    return typeof candidate.tabId === 'string' && candidate.tabId ? leaf(candidate.tabId) : null;
  }
  if (candidate.type === 'split') {
    const axis = candidate.axis === 'row' || candidate.axis === 'column' ? candidate.axis : null;
    if (!axis || !Array.isArray(candidate.children) || candidate.children.length !== 2) return null;
    const a = parseNode(candidate.children[0], seenIds, depth + 1);
    const b = parseNode(candidate.children[1], seenIds, depth + 1);
    if (!a || !b) return null;
    let id = typeof candidate.id === 'string' && candidate.id && !seenIds.has(candidate.id)
      ? candidate.id
      : newNodeId();
    seenIds.add(id);
    const sizesRaw = Array.isArray(candidate.sizes) ? candidate.sizes[0] : undefined;
    return { type: 'split', id, axis, children: [a, b], sizes: clampSizes(sizesRaw) };
  }
  return null;
}

/** Recover a stored layout (v2 tree or v1 flat kind), pruning dead panes. */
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
      version?: unknown;
      root?: unknown;
      focused?: unknown;
      kind?: unknown;
      panes?: unknown;
      ratios?: { cols?: [number, number]; rows?: [number, number] };
    };
    const focused = typeof candidate.focused === 'string' ? candidate.focused : activeId;
    if (candidate.root !== undefined && candidate.root !== null) {
      const root = parseNode(candidate.root, new Set());
      if (!root) return fallback;
      return reconcileSplit({ root, focused }, tabs, activeId);
    }
    const kind = candidate.kind;
    if (kind !== 'single' && kind !== 'columns' && kind !== 'rows' && kind !== 'grid') {
      return fallback;
    }
    const paneIds = Array.isArray(candidate.panes)
      ? candidate.panes.filter((id): id is string => typeof id === 'string')
      : [];
    const layout = normalizeSplit(kind, paneIds, focused, candidate.ratios);
    return reconcileSplit(layout, tabs, activeId);
  } catch {
    return fallback;
  }
}

export function readStoredSplit(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return (
      window.localStorage.getItem(SPLIT_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_SPLIT_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

export function saveStoredSplit(layout: SplitState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SPLIT_STORAGE_KEY,
      JSON.stringify({ version: 2, root: layout.root, focused: layout.focused }),
    );
  } catch {
    // Quota / private mode: split view still works for this session.
  }
}
