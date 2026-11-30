import { describe, expect, it } from 'vitest';
import {
  buildFileTree,
  directoryPaths,
  flattenFileTree,
  normalizeWorkspacePath,
  toggleCollapsed,
} from './file-tree';

const files = [
  { path: 'notes/2026-11-29.md', size: 120 },
  { path: 'notes/2026-11-28.md', size: 80 },
  { path: 'agent.md', size: 400 },
  { path: 'data/prices/q3.csv', size: 1000 },
  { path: 'tasks/run-10.md', size: 10 },
  { path: 'tasks/run-2.md', size: 20 },
];

describe('file tree', () => {
  it('nests flat paths into directories, directories first at each level', () => {
    const tree = buildFileTree(files);
    expect(tree.map((node) => node.name)).toEqual(['data', 'notes', 'tasks', 'agent.md']);
    const notes = tree[1];
    expect(notes.kind).toBe('directory');
    expect(notes.children.map((node) => node.name)).toEqual(['2026-11-28.md', '2026-11-29.md']);
    const data = tree[0];
    expect(data.children[0].path).toBe('data/prices');
    expect(data.children[0].children[0].path).toBe('data/prices/q3.csv');
  });

  it('sorts names naturally so run-2 precedes run-10', () => {
    const tasks = buildFileTree(files).find((node) => node.name === 'tasks');
    expect(tasks?.children.map((node) => node.name)).toEqual(['run-2.md', 'run-10.md']);
  });

  it('aggregates directory size and file count', () => {
    const tree = buildFileTree(files);
    expect(tree[0]).toMatchObject({ path: 'data', size: 1000, fileCount: 1 });
    expect(tree[1]).toMatchObject({ size: 200, fileCount: 2 });
    expect(directoryPaths(tree)).toEqual(['data', 'data/prices', 'notes', 'tasks']);
  });

  it('flattens only visible rows and hides descendants of a collapsed directory', () => {
    const tree = buildFileTree(files);
    const expanded = flattenFileTree(tree).map((row) => `${row.depth}:${row.node.path}`);
    expect(expanded).toContain('2:data/prices/q3.csv');

    const collapsed = new Set(['data']);
    const visible = flattenFileTree(tree, collapsed).map((row) => row.node.path);
    expect(visible).toContain('data');
    expect(visible).not.toContain('data/prices');
    expect(visible).not.toContain('data/prices/q3.csv');
    // Siblings are unaffected.
    expect(visible).toContain('notes/2026-11-29.md');
  });

  it('toggles collapsed state immutably', () => {
    const original = new Set<string>();
    const collapsed = toggleCollapsed(original, 'notes');
    expect(collapsed.has('notes')).toBe(true);
    expect(original.size).toBe(0);
    expect(toggleCollapsed(collapsed, 'notes').has('notes')).toBe(false);
  });

  it('normalizes separators and refuses traversal or empty paths', () => {
    expect(normalizeWorkspacePath('notes\\a.md')).toBe('notes/a.md');
    expect(normalizeWorkspacePath('/notes/a.md')).toBe('notes/a.md');
    expect(normalizeWorkspacePath('  notes//./a.md ')).toBe('notes/a.md');
    expect(normalizeWorkspacePath('../secret')).toBeNull();
    expect(normalizeWorkspacePath('notes/../secret')).toBeNull();
    expect(normalizeWorkspacePath('')).toBeNull();
    expect(normalizeWorkspacePath('/')).toBeNull();
    expect(buildFileTree([{ path: '../escape', size: 1 }, { path: '', size: 1 }])).toEqual([]);
  });

  it('tolerates a size that is missing or NaN', () => {
    const tree = buildFileTree([{ path: 'a.md', size: Number.NaN }]);
    expect(tree[0]).toMatchObject({ path: 'a.md', size: 0 });
  });
});
