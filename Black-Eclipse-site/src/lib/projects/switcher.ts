// ── Project switcher list logic (pure) ───────────────────────────────────────
// One place that turns the approved TrustedRoot list + the read-only default
// folder into what the switcher shows: an implicit "default repo" row when the
// fallback folder is not itself approved, recent-first ordering, a short primary
// group, and client-side search. No React and no network here.

import { projectDisplayName } from './display';

/** Stable id for the implicit default-folder row (never a real TrustedRoot id). */
export const DEFAULT_PROJECT_ID = '__default__';

/** How many projects stay visible before the "Other projects" group. */
export const PROJECT_PRIMARY_COUNT = 4;

export interface SwitcherRoot {
  id: string;
  path: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  selected: boolean;
  /** Optional project artwork; the avatar falls back to a neutral initial. */
  faviconUrl?: string | null;
}

export interface ProjectList {
  /** Every row in display order (synthetic default included when needed). */
  projects: SwitcherRoot[];
  /** The first `limit` rows, shown directly in the popover. */
  top: SwitcherRoot[];
  /** Everything after `top`, collapsed under "Other projects". */
  others: SwitcherRoot[];
  /** The row that should show as active, or the missing binding id. */
  activeId: string | null;
  /** Id that stands for the default fallback folder, when there is one. */
  defaultId: string | null;
  /** True when `defaultId` is the implicit, non-approved default row. */
  syntheticDefault: boolean;
}

/** Case/separator-insensitive comparison for local paths. */
export function sameProjectPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** Recent-first; a never-used project sorts by when it was approved. */
export function sortProjectsByRecent<T extends SwitcherRoot>(roots: readonly T[]): T[] {
  return [...roots].sort((a, b) => {
    const recency = (b.lastUsedAt || b.createdAt || '').localeCompare(a.lastUsedAt || a.createdAt || '');
    if (recency !== 0) return recency;
    return projectDisplayName(a).localeCompare(projectDisplayName(b));
  });
}

/**
 * Build the popover's rows. When `defaultRoot` is not one of the approved roots
 * it becomes an implicit first row (the built-in repo fallback), so an unbound
 * chat still names the folder it will really use. Selecting that row clears the
 * selection (onSelect(null)); it can be neither renamed nor removed.
 */
export function buildProjectList(
  roots: readonly SwitcherRoot[],
  defaultRoot: string | null | undefined,
  currentRootId: string | null,
  limit = PROJECT_PRIMARY_COUNT,
): ProjectList {
  const sorted = sortProjectsByRecent(roots);
  let projects: SwitcherRoot[] = sorted;
  let defaultId: string | null = null;
  let syntheticDefault = false;

  if (defaultRoot) {
    const approved = sorted.find((root) => sameProjectPath(root.path, defaultRoot)) ?? null;
    if (approved) {
      defaultId = approved.id;
    } else {
      syntheticDefault = true;
      defaultId = DEFAULT_PROJECT_ID;
      projects = [
        {
          id: DEFAULT_PROJECT_ID,
          path: defaultRoot,
          label: null,
          createdAt: '',
          lastUsedAt: null,
          selected: currentRootId === null,
        },
        ...sorted,
      ];
    }
  }

  const size = Math.max(1, limit);
  return {
    projects,
    top: projects.slice(0, size),
    others: projects.slice(size),
    activeId: currentRootId ?? defaultId,
    defaultId,
    syntheticDefault,
  };
}

/** Case-insensitive search over the display name and the full path. */
export function filterProjects<T extends SwitcherRoot>(projects: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...projects];
  return projects.filter((root) => {
    const name = projectDisplayName(root).toLowerCase();
    return name.includes(needle) || root.path.toLowerCase().includes(needle);
  });
}

export const AVATAR_HUES = ['amber', 'sky', 'violet', 'rose', 'teal', 'orange', 'indigo'] as const;
export type AvatarHue = (typeof AVATAR_HUES)[number];

/** Initial + deterministic tint for an approved project (no stored metadata). */
export function projectAvatar(project: { id?: string; path?: string | null; label?: string | null }): {
  initial: string;
  hue: AvatarHue;
} {
  const name = projectDisplayName(project).trim();
  const initial = (name.charAt(0) || '?').toUpperCase();
  const key = project.id || project.path || name;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return { initial, hue: AVATAR_HUES[hash % AVATAR_HUES.length] };
}

