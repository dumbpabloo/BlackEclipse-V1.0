import { describe, expect, it } from 'vitest';
import {
  assignFocusedPane,
  focusPane,
  normalizeSplit,
  paneCapacity,
  parseStoredSplit,
  reconcileSplit,
  removePane,
  singleLayout,
  splitSelection,
} from './split-layout';
import { createTab, type DesktopTab } from './tabs';

const tab = (id: string, page: DesktopTab['page'] = 'chat'): DesktopTab => createTab(page, id);

describe('split layout', () => {
  it('caps panes to the layout capacity', () => {
    expect(paneCapacity('single')).toBe(1);
    expect(paneCapacity('columns')).toBe(2);
    expect(paneCapacity('grid')).toBe(4);
  });

  it('collapses a split with fewer than two panes to single', () => {
    expect(normalizeSplit('columns', ['a'], 'a').kind).toBe('single');
    expect(normalizeSplit('columns', ['a', 'a'], 'a').kind).toBe('single');
  });

  it('drops duplicates and repairs focus', () => {
    const layout = normalizeSplit('grid', ['a', 'a', 'b', 'c', 'd'], 'zzz');
    expect(layout.kind).toBe('grid');
    expect(layout.panes).toEqual(['a', 'b', 'c', 'd']);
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
    expect(reconcileSplit(layout, tabs, 'a').kind).toBe('single');
    const grid = normalizeSplit('grid', ['a', 'b', 'c'], 'a');
    expect(reconcileSplit(grid, tabs, 'a').panes).toEqual(['a', 'b']);
  });

  it('replaces the focused pane when another chat tab is chosen', () => {
    const tabs = [tab('a'), tab('b'), tab('c')];
    const layout = normalizeSplit('columns', ['a', 'b'], 'b');
    expect(assignFocusedPane(layout, tabs, 'c')).toMatchObject({
      kind: 'columns',
      panes: ['a', 'c'],
      focused: 'c',
    });
    // An already-visible tab just takes focus.
    expect(assignFocusedPane(layout, tabs, 'a').focused).toBe('a');
  });

  it('removing a pane leaves its tab open and demotes when one remains', () => {
    const layout = normalizeSplit('columns', ['a', 'b'], 'a');
    const next = removePane(layout, 'a');
    expect(next.kind).toBe('single');
    expect(next.panes).toEqual(['b']);
    expect(next.focused).toBe('b');
  });

  it('restores a stored layout only when its panes still exist', () => {
    const tabs = [tab('a'), tab('b'), tab('c', 'portfolio')];
    const stored = JSON.stringify({
      kind: 'columns',
      panes: ['a', 'c'],
      focused: 'a',
      ratios: { cols: [30, 70], rows: [50, 50] },
    });
    expect(parseStoredSplit(stored, tabs, 'a').kind).toBe('single');
    const ok = parseStoredSplit(
      JSON.stringify({ kind: 'columns', panes: ['a', 'b'], focused: 'b' }),
      tabs,
      'a',
    );
    expect(ok.kind).toBe('columns');
    expect(ok.focused).toBe('b');
  });

  it('singleLayout always has one pane', () => {
    expect(singleLayout('a')).toMatchObject({ kind: 'single', panes: ['a'], focused: 'a' });
  });
});
