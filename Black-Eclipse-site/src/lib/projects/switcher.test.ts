import { describe, expect, it } from 'vitest';

import {
  AVATAR_HUES,
  DEFAULT_PROJECT_ID,
  buildProjectList,
  filterProjects,
  projectAvatar,
  sameProjectPath,
  sortProjectsByRecent,
  type SwitcherRoot,
} from './switcher';

function root(id: string, overrides: Partial<SwitcherRoot> = {}): SwitcherRoot {
  return {
    id,
    path: `C:\\work\\${id}`,
    label: id,
    createdAt: '2026-01-01T00:00:00Z',
    lastUsedAt: null,
    selected: false,
    ...overrides,
  };
}

describe('project switcher list', () => {
  it('sorts recently used projects first, then never-used by approval order', () => {
    const a = root('alpha', { createdAt: '2026-01-01T00:00:00Z' });
    const b = root('beta', { createdAt: '2026-02-01T00:00:00Z', lastUsedAt: '2026-03-01T00:00:00Z' });
    const c = root('gamma', { createdAt: '2026-03-01T00:00:00Z' });
    expect(sortProjectsByRecent([a, b, c]).map((r) => r.id)).toEqual(['beta', 'gamma', 'alpha']);
  });

  it('adds the default folder as a synthetic first row when it is not approved', () => {
    const list = buildProjectList([root('alpha'), root('beta')], 'C:\\repo', null);
    expect(list.projects[0].id).toBe(DEFAULT_PROJECT_ID);
    expect(list.projects[0].path).toBe('C:\\repo');
    expect(list.syntheticDefault).toBe(true);
    expect(list.activeId).toBe(DEFAULT_PROJECT_ID);
    expect(list.top.map((r) => r.id)).toEqual([DEFAULT_PROJECT_ID, 'alpha', 'beta']);
  });

  it('reuses the approved root that matches the default path (no duplicate row)', () => {
    const alpha = root('alpha', { path: 'C:/work/alpha' });
    const list = buildProjectList([alpha, root('beta')], 'c:\\work\\alpha\\', null);
    expect(list.syntheticDefault).toBe(false);
    expect(list.projects).toHaveLength(2);
    expect(list.defaultId).toBe('alpha');
    expect(list.activeId).toBe('alpha');
  });

  it('keeps a chat binding active even when it is not the default', () => {
    const list = buildProjectList([root('alpha'), root('beta')], 'C:\\repo', 'beta');
    expect(list.activeId).toBe('beta');
    expect(list.defaultId).toBe(DEFAULT_PROJECT_ID);
  });

  it('keeps the synthetic root while a nested sub-project is selected', () => {
    const sub = root('root_sub', { selected: true });
    const list = buildProjectList([sub], 'C:\\repo', 'root_sub');
    expect(list.projects.map((r) => r.id)).toEqual([DEFAULT_PROJECT_ID, 'root_sub']);
    expect(list.defaultId).toBe(DEFAULT_PROJECT_ID);
    expect(list.activeId).toBe('root_sub');
    expect(list.syntheticDefault).toBe(true);
  });

  it('splits after the primary count and keeps the rest under others', () => {
    const roots = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => root(id));
    const list = buildProjectList(roots, null, 'e', 4);
    expect(list.top.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(list.others.map((r) => r.id)).toEqual(['e', 'f']);
    expect(list.projects).toHaveLength(6);
  });

  it('handles no approved roots and no default honestly', () => {
    const list = buildProjectList([], null, null);
    expect(list.projects).toEqual([]);
    expect(list.activeId).toBeNull();
    expect(list.defaultId).toBeNull();
  });

  it('does not swallow an unknown (revoked) binding', () => {
    const list = buildProjectList([root('alpha')], 'C:\\repo', 'root_missing');
    expect(list.activeId).toBe('root_missing');
    expect(list.projects.some((r) => r.id === 'root_missing')).toBe(false);
  });
});

describe('project search and avatar', () => {
  it('matches on name or path, ignoring case and surrounding spaces', () => {
    const roots = [root('alpha', { path: 'C:\\work\\alpha' }), root('beta', { path: 'D:\\Trading\\beta' })];
    expect(filterProjects(roots, '  ALP ').map((r) => r.id)).toEqual(['alpha']);
    expect(filterProjects(roots, 'trading').map((r) => r.id)).toEqual(['beta']);
    expect(filterProjects(roots, '')).toHaveLength(2);
  });

  it('derives a stable initial and hue from the project identity', () => {
    const first = projectAvatar({ id: 'root_abc', label: 'black eclipse', path: 'C:\\x' });
    const again = projectAvatar({ id: 'root_abc', label: 'renamed', path: 'C:\\x' });
    expect(first.initial).toBe('B');
    expect(first.hue).toBe(again.hue);
    expect(AVATAR_HUES).toContain(first.hue);
    expect(projectAvatar({ id: 'root_root', label: '/', path: '/' }).initial).toBe('/');
  });

  it('compares paths across separators, trailing slashes and case', () => {
    expect(sameProjectPath('C:\\Work\\Alpha\\', 'c:/work/alpha')).toBe(true);
    expect(sameProjectPath('C:\\work\\alpha', 'C:\\work\\beta')).toBe(false);
    expect(sameProjectPath(null, 'C:\\work')).toBe(false);
  });
});
