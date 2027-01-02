import { describe, expect, it } from 'vitest';
import {
  assignFocusedPane,
  focusPane,
  isSplit,
  moveTabIntoPane,
  moveTabToSide,
  normalizeSplit,
  paneCapacity,
  panesOf,
  parseStoredSplit,
  reconcileSplit,
  removePane,
  resizeSplitNode,
  singleLayout,
  splitPane,
  splitSelection,
  type SplitState,
} from './split-layout';
import { createTab, type DesktopTab } from './tabs';

const tab = (id: string, page: DesktopTab['page'] = 'chat'): DesktopTab => createTab(page, id);

describe('split layout tree', () => {
  it('caps panes to the legacy layout capacity', () => {
    expect(paneCapacity('single')).toBe(1);
    expect(paneCapacity('columns')).toBe(2);
    expect(paneCapacity('grid')).toBe(4);
  });

  it('collapses a split with fewer than two panes to single', () => {
    expect(normalizeSplit('columns', ['a'], 'a').root).toMatchObject({ type: 'leaf', tabId: 'a' });
    expect(isSplit(normalizeSplit('columns', ['a', 'a'], 'a'))).toBe(false);
  });

  it('drops duplicates and repairs focus', () => {
    const layout = normalizeSplit('grid', ['a', 'a', 'b', 'c', 'd'], 'zzz');
    expect(isSplit(layout)).toBe(true);
    expect(panesOf(layout)).toEqual(['a', 'b', 'c', 'd']);
    expect(layout.focused).toBe('a');
  });

  it('focuses only a pane in the layout', () => {
    const layout = normalizeSplit('columns', ['a', 'b'], 'a');
    expect(focusPane(layout, 'b').focused).toBe('b');
    expect(focusPane(layout, 'c')).toBe(layout);
  });

  it('picks selected chat tabs first and fills the remaining slots', () => {
    const tabs = [tab('a'), tab('b', 'portfolio'), tab('c'), tab('d')];
    expect(splitSelection(tabs, ['d'], 'columns')).toEqual(['d', 'a']);
    expect(splitSelection(tabs, ['a', 'd'], 'columns')).toEqual(['a', 'd']);
    expect(splitSelection([tab('a')], ['a'], 'columns')).toBeNull();
  });

  it('reconciles removed and non-chat tabs out of a split', () => {
    const tabs = [tab('a'), tab('b'), tab('c', 'portfolio')];
    const layout = normalizeSplit('columns', ['a', 'c'], 'a');
    expect(isSplit(reconcileSplit(layout, tabs, 'a'))).toBe(false);
    const grid = normalizeSplit('grid', ['a', 'b', 'c'], 'a');
    expect(panesOf(reconcileSplit(grid, tabs, 'a'))).toEqual(['a', 'b']);
  });

  it('replaces the focused pane when another chat tab is chosen', () => {
    const tabs = [tab('a'), tab('b'), tab('c')];
    const layout = normalizeSplit('columns', ['a', 'b'], 'b');
    expect(assignFocusedPane(layout, tabs, 'c')).toMatchObject({ focused: 'c' });
    expect(panesOf(assignFocusedPane(layout, tabs, 'c'))).toEqual(['a', 'c']);
    // An already-visible tab just takes focus.
    expect(assignFocusedPane(layout, tabs, 'a').focused).toBe('a');
  });

  it('removing a pane leaves its tab open and demotes when one remains', () => {
    const layout = normalizeSplit('columns', ['a', 'b'], 'a');
    const next = removePane(layout, 'a');
    expect(isSplit(next)).toBe(false);
    expect(panesOf(next)).toEqual(['b']);
    expect(next.focused).toBe('b');
  });

  it('restores a stored layout only when its panes still exist', () => {
    const tabs = [tab('a'), tab('b'), tab('c', 'portfolio')];
    const legacy = JSON.stringify({
      kind: 'columns',
      panes: ['a', 'c'],
      focused: 'a',
      ratios: { cols: [30, 70], rows: [50, 50] },
    });
    expect(isSplit(parseStoredSplit(legacy, tabs, 'a'))).toBe(false);
    const ok = parseStoredSplit(
      JSON.stringify({ kind: 'columns', panes: ['a', 'b'], focused: 'b' }),
      tabs,
      'a',
    );
    expect(isSplit(ok)).toBe(true);
    expect(ok.focused).toBe('b');
  });

  it('round-trips a v2 tree through storage parsing', () => {
    const tabs = [tab('a'), tab('b')];
    const layout = splitPane(singleLayout('a'), 'a', 'bottom', 'b', 40);
    const stored = JSON.stringify({ version: 2, root: layout.root, focused: 'b' });
    const parsed = parseStoredSplit(stored, tabs, 'a');
    expect(panesOf(parsed)).toEqual(['a', 'b']);
    expect(parsed.focused).toBe('b');
    const root = parsed.root;
    expect(root && root.type === 'split' ? root.sizes : null).toEqual([40, 60]);
  });

  it('splits a specific pane on any side and focuses the new pane', () => {
    const base = splitPane(singleLayout('a'), 'a', 'right', 'b');
    const next = splitPane(base, 'a', 'bottom', 'c');
    expect(panesOf(next)).toEqual(['a', 'c', 'b']);
    expect(next.focused).toBe('c');
    // The new leaf sits below 'a', and 'b' stays to the right.
    expect(next.root).toMatchObject({ type: 'split', axis: 'row' });
  });

  it('moves an existing pane to the side of another pane without duplicating it', () => {
    const base = splitPane(singleLayout('a'), 'a', 'right', 'b');
    const moved = moveTabToSide(base, 'a', 'b', 'bottom');
    expect(panesOf(moved)).toEqual(['b', 'a']);
    expect(moved.focused).toBe('a');
    const root = moved.root;
    expect(root && root.type === 'split' ? root.axis : null).toBe('column');
  });

  it('moves a tab into a pane center (replaces its view)', () => {
    const base = splitPane(singleLayout('a'), 'a', 'right', 'b');
    const moved = moveTabIntoPane(base, 'b', 'a');
    expect(panesOf(moved)).toEqual(['b']);
    expect(isSplit(moved)).toBe(false);
    expect(moved.focused).toBe('b');
    const across = moveTabIntoPane(base, 'c', 'a');
    expect(panesOf(across)).toEqual(['c', 'b']);
    expect(across.focused).toBe('c');
  });

  it('resizes one split node and clamps the ratio', () => {
    const base = splitPane(singleLayout('a'), 'a', 'right', 'b');
    const node = base.root;
    if (!node || node.type !== 'split') throw new Error('expected split root');
    const resized = resizeSplitNode(base, node.id, 25);
    const root = resized.root;
    expect(root && root.type === 'split' ? root.sizes : null).toEqual([25, 75]);
    const clamped = resizeSplitNode(base, node.id, 99);
    const cr = clamped.root;
    expect(cr && cr.type === 'split' ? cr.sizes : null).toEqual([90, 10]);
  });

  it('singleLayout always has one pane', () => {
    const layout: SplitState = singleLayout('a');
    expect(isSplit(layout)).toBe(false);
    expect(panesOf(layout)).toEqual(['a']);
  });
});
