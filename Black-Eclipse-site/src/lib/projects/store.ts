'use client';

// ── Shared workspace projects store ──────────────────────────────────────────
// Keeps the approved TrustedRoot list, implicit default root, and per-project
// sidebar collapse state in ONE place so Sidebar and ProjectChip stay instantly
// in sync when projects are added, renamed, removed, or bound to a chat.

import { create } from 'zustand';
import type { TrustedRoot } from '@/lib/harness/clients/code-client';

export type ProjectStoreRuntime = 'ready' | 'unavailable' | 'error';

const COLLAPSED_PROJECTS_KEY = 'be_collapsed_projects_v1';
const PROJECT_PARENTS_KEY = 'be_project_parents_v1';
const PENDING_PROJECT_KEY = 'eclipse.pendingProjectRoot';

export interface PendingProjectChoice {
  rootId: string;
  path: string;
}

/** Broadcast event whenever a conversation's project binding changes. */
export const CHAT_PROJECT_CHANGED_EVENT = 'be:chat-project-changed';

export interface ChatProjectChangedDetail {
  chatId: string;
  workspaceRootId: string | null;
  workspacePath: string | null;
}

export function emitChatProjectChanged(detail: ChatProjectChangedDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ChatProjectChangedDetail>(CHAT_PROJECT_CHANGED_EVENT, { detail }));
}

export function readPendingProject(): PendingProjectChoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PENDING_PROJECT_KEY) || 'null') as Partial<PendingProjectChoice> | null;
    if (!parsed || typeof parsed.rootId !== 'string' || typeof parsed.path !== 'string') return null;
    return { rootId: parsed.rootId, path: parsed.path };
  } catch {
    return null;
  }
}

export function writePendingProject(value: PendingProjectChoice | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) window.localStorage.setItem(PENDING_PROJECT_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(PENDING_PROJECT_KEY);
  } catch {
    /* storage unavailable */
  }
}

function readCollapsedProjects(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(COLLAPSED_PROJECTS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeCollapsedProjects(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify(ids));
  } catch {
    /* storage unavailable */
  }
}

function readProjectParents(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PROJECT_PARENTS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && k && v && k !== v) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeProjectParents(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PROJECT_PARENTS_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable */
  }
}

function wouldParentCycle(parents: Record<string, string>, id: string, parentId: string | null): boolean {
  if (!parentId) return false;
  if (parentId === id) return true;
  let cur: string | undefined = parentId;
  const seen = new Set<string>();
  while (cur) {
    if (cur === id || seen.has(cur)) return true;
    seen.add(cur);
    cur = parents[cur];
  }
  return false;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? 'Project request failed.');
  return body;
}

export interface WorkspaceProjectsStore {
  roots: TrustedRoot[];
  defaultRoot: string | null;
  /** Stable built-in root for the project tree (never moved by project selection). */
  fallbackRoot: string | null;
  /** Currently selected approved root, or null for the built-in default. */
  selectedRootId: string | null;
  pending: PendingProjectChoice | null;
  runtime: ProjectStoreRuntime;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  collapsedIds: string[];
  parentById: Record<string, string>;
  hydrateCollapsed: () => void;
  hydratePending: () => void;
  setPending: (value: PendingProjectChoice | null) => void;
  toggleCollapsed: (projectId: string) => void;
  setCollapsed: (projectId: string, collapsed: boolean) => void;
  setProjectParent: (projectId: string, parentId: string | null) => void;
  refresh: () => Promise<void>;
  setRootsSnapshot: (
    roots: TrustedRoot[],
    defaultRoot: string | null,
    runtime?: ProjectStoreRuntime,
    fallbackRoot?: string | null,
    selectedRootId?: string | null,
  ) => void;
  renameProject: (rootId: string, label: string) => Promise<void>;
  removeProject: (rootId: string) => Promise<void>;
  selectGlobalProject: (rootId: string | null) => Promise<void>;
  bindChatProject: (chatId: string, rootId: string | null) => Promise<{ workspaceRootId: string | null; workspacePath: string | null }>;
}

let inFlightRefresh: Promise<void> | null = null;

export const useWorkspaceProjectsStore = create<WorkspaceProjectsStore>((set, get) => ({
  roots: [],
  defaultRoot: null,
  fallbackRoot: null,
  selectedRootId: null,
  pending: null,
  runtime: 'ready',
  loaded: false,
  loading: false,
  error: null,
  collapsedIds: [],
  parentById: {},

  hydrateCollapsed: () => {
    set({ collapsedIds: readCollapsedProjects(), parentById: readProjectParents() });
  },

  hydratePending: () => {
    set({ pending: readPendingProject() });
  },

  setPending: (value) => {
    writePendingProject(value);
    set({ pending: value });
  },

  toggleCollapsed: (projectId) => {
    const prev = get().collapsedIds;
    const next = prev.includes(projectId)
      ? prev.filter((id) => id !== projectId)
      : [...prev, projectId];
    writeCollapsedProjects(next);
    set({ collapsedIds: next });
  },

  setCollapsed: (projectId, collapsed) => {
    const prev = get().collapsedIds;
    const has = prev.includes(projectId);
    if (collapsed === has) return;
    const next = collapsed ? [...prev, projectId] : prev.filter((id) => id !== projectId);
    writeCollapsedProjects(next);
    set({ collapsedIds: next });
  },

  setProjectParent: (projectId, parentId) => {
    const prev = get().parentById;
    if (parentId && wouldParentCycle(prev, projectId, parentId)) return;
    const next = { ...prev };
    if (parentId) next[projectId] = parentId;
    else delete next[projectId];
    writeProjectParents(next);
    set({ parentById: next });
  },

  setRootsSnapshot: (roots, defaultRoot, runtime = 'ready', fallbackRoot, selectedRootId) => {
    const selectedFromRoots = roots.find((r) => r.selected)?.id ?? null;
    set((state) => ({
      roots,
      defaultRoot,
      // Missing fields (older server / partial responses) keep the last stable
      // values instead of collapsing the tree back to the selected root.
      fallbackRoot:
        typeof fallbackRoot === 'string' ? fallbackRoot : state.fallbackRoot ?? defaultRoot,
      selectedRootId:
        selectedRootId !== undefined ? selectedRootId : selectedFromRoots,
      runtime,
      loaded: true,
      loading: false,
      error: null,
    }));
  },

  refresh: async () => {
    if (inFlightRefresh) return inFlightRefresh;
    set({ loading: true });
    inFlightRefresh = (async () => {
      try {
        const data = await fetchJson<{
          roots?: TrustedRoot[];
          defaultRoot?: string | null;
          fallbackRoot?: string | null;
          selectedRootId?: string | null;
        }>('/api/workspace/roots');
        const roots = Array.isArray(data.roots) ? data.roots : [];
        const defaultRoot = typeof data.defaultRoot === 'string' ? data.defaultRoot : null;
        set((state) => ({
          roots,
          defaultRoot,
          fallbackRoot:
            typeof data.fallbackRoot === 'string' ? data.fallbackRoot : state.fallbackRoot ?? defaultRoot,
          selectedRootId:
            typeof data.selectedRootId === 'string'
              ? data.selectedRootId
              : roots.find((r) => r.selected)?.id ?? null,
          runtime: 'ready',
          loaded: true,
          loading: false,
          error: null,
        }));
      } catch (err) {
        set({
          runtime: 'error',
          loaded: true,
          loading: false,
          error: err instanceof Error ? err.message : null,
        });
      } finally {
        inFlightRefresh = null;
      }
    })();
    return inFlightRefresh;
  },

  renameProject: async (rootId, label) => {
    const next = label.trim();
    if (!next) return;
    const body = await fetchJson<{ root: TrustedRoot }>(
      `/api/workspace/roots/${encodeURIComponent(rootId)}`,
      { method: 'PATCH', body: JSON.stringify({ label: next }) },
    );
    set((state) => ({
      roots: state.roots.map((r) => (r.id === rootId ? body.root : r)),
    }));
  },

  removeProject: async (rootId) => {
    await fetchJson(`/api/workspace/roots/${encodeURIComponent(rootId)}`, { method: 'DELETE' });
    set((state) => {
      const grandParent = state.parentById[rootId] ?? null;
      const nextParents: Record<string, string> = {};
      for (const [child, parent] of Object.entries(state.parentById)) {
        if (child === rootId) continue;
        if (parent === rootId) {
          if (grandParent && grandParent !== child) nextParents[child] = grandParent;
        } else {
          nextParents[child] = parent;
        }
      }
      writeProjectParents(nextParents);
      return {
        roots: state.roots.filter((r) => r.id !== rootId),
        parentById: nextParents,
      };
    });
  },

  selectGlobalProject: async (rootId) => {
    await fetchJson('/api/workspace/roots/select', {
      method: 'POST',
      body: JSON.stringify({ rootId }),
    });
    await get().refresh();
  },

  bindChatProject: async (chatId, rootId) => {
    const res = await fetchJson<{
      project?: { workspaceRootId: string | null; workspacePath: string | null } | null;
    }>('/api/chat/session/project', {
      method: 'POST',
      body: JSON.stringify({ chatId, rootId }),
    });
    const workspaceRootId = res.project?.workspaceRootId ?? rootId ?? null;
    const workspacePath =
      res.project?.workspacePath ??
      (rootId ? get().roots.find((r) => r.id === rootId)?.path ?? null : null);
    emitChatProjectChanged({ chatId, workspaceRootId, workspacePath });
    return { workspaceRootId, workspacePath };
  },
}));
