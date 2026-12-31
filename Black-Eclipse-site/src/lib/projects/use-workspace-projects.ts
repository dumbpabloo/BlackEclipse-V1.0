'use client';

// ── Workspace projects (one read/write door for every surface) ───────────────
// A "project" is an approved folder (`TrustedRoot`). This hook owns the client's
// view of them for BOTH selectors:
//   • mode 'chat'   — the folder bound to ONE conversation, with the pre-chat
//                     pending choice remembered in localStorage.
//   • mode 'global' — the globally selected folder (Builds and new chats).
//
// The browser only ever sends an approved root ID; the runtime resolves it.
// Renaming is a display label only and never changes the path.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TrustedRoot } from '@/lib/harness/clients/code-client';
import {
  CHAT_PROJECT_CHANGED_EVENT,
  emitChatProjectChanged,
  readPendingProject,
  useWorkspaceProjectsStore,
  type ChatProjectChangedDetail,
} from './store';

export type ProjectRuntime = 'ready' | 'unavailable' | 'error';
export type ProjectMode = 'chat' | 'global';

export interface PendingProject {
  rootId: string;
  path: string;
}

interface SessionProject {
  chatId?: string;
  workspaceRootId: string | null;
  workspacePath: string | null;
}

interface RootsResponse {
  roots?: TrustedRoot[];
  defaultRoot?: string | null;
  fallbackRoot?: string | null;
  selectedRootId?: string | null;
  runtime?: ProjectRuntime;
  project?: SessionProject | null;
}

const readPending = readPendingProject;

async function callJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? 'That project change could not be saved.');
  return body;
}

export interface WorkspaceProjects {
  roots: TrustedRoot[];
  defaultRoot: string | null;
  currentRootId: string | null;
  currentPath: string | null;
  currentRoot: TrustedRoot | null;
  pending: PendingProject | null;
  runtime: ProjectRuntime;
  loading: boolean;
  busy: boolean;
  error: string | null;
  select: (rootId: string | null) => Promise<void>;
  rename: (rootId: string, label: string) => Promise<void>;
  remove: (rootId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useWorkspaceProjects(options: {
  chatId?: string | null;
  mode?: ProjectMode;
}): WorkspaceProjects {
  const { chatId = null, mode = 'chat' } = options;
  const roots = useWorkspaceProjectsStore((s) => s.roots);
  const defaultRoot = useWorkspaceProjectsStore((s) => s.defaultRoot);
  const pending = useWorkspaceProjectsStore((s) => s.pending);
  const storeRuntime = useWorkspaceProjectsStore((s) => s.runtime);
  const setRootsSnapshot = useWorkspaceProjectsStore((s) => s.setRootsSnapshot);
  const setPending = useWorkspaceProjectsStore((s) => s.setPending);
  const hydratePending = useWorkspaceProjectsStore((s) => s.hydratePending);
  const [project, setProject] = useState<SessionProject | null>(null);
  const [runtime, setRuntime] = useState<ProjectRuntime>(storeRuntime);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingApplied = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (mode === 'chat' && chatId) {
        const data = await callJson<RootsResponse>(
          `/api/chat/session/project?chatId=${encodeURIComponent(chatId)}`,
        );
        const nextRoots = Array.isArray(data.roots) ? data.roots : [];
        const nextDefault = typeof data.defaultRoot === 'string' ? data.defaultRoot : null;
        const nextFallback = typeof data.fallbackRoot === 'string' ? data.fallbackRoot : undefined;
        const nextSelected = typeof data.selectedRootId === 'string' ? data.selectedRootId : undefined;
        const nextRuntime = data.runtime ?? 'ready';
        setProject(data.project ?? null);
        setRootsSnapshot(nextRoots, nextDefault, nextRuntime, nextFallback, nextSelected);
        setRuntime(nextRuntime);
      } else {
        const data = await callJson<RootsResponse>('/api/workspace/roots');
        const nextRoots = Array.isArray(data.roots) ? data.roots : [];
        const nextDefault = typeof data.defaultRoot === 'string' ? data.defaultRoot : null;
        const nextFallback = typeof data.fallbackRoot === 'string' ? data.fallbackRoot : undefined;
        const nextSelected = typeof data.selectedRootId === 'string' ? data.selectedRootId : undefined;
        setRootsSnapshot(nextRoots, nextDefault, 'ready', nextFallback, nextSelected);
        setRuntime('ready');
        if (mode === 'global') {
          const selected = nextRoots.find((root) => root.selected) ?? null;
          setProject(
            selected
              ? { workspaceRootId: selected.id, workspacePath: selected.path }
              : null,
          );
        } else {
          hydratePending();
        }
      }
      setError(null);
    } catch (err) {
      setRuntime('error');
      setError(err instanceof Error ? err.message : null);
    } finally {
      setLoading(false);
    }
  }, [chatId, hydratePending, mode, setRootsSnapshot]);

  useEffect(() => {
    pendingApplied.current = false;
    void load();
  }, [load]);

  // Stay in sync when the sidebar (or another surface) binds this chat's project.
  useEffect(() => {
    if (mode !== 'chat' || !chatId || typeof window === 'undefined') return;
    const onProjectChanged = (e: Event) => {
      const detail = (e as CustomEvent<ChatProjectChangedDetail>).detail;
      if (!detail || detail.chatId !== chatId) return;
      setProject({
        chatId,
        workspaceRootId: detail.workspaceRootId,
        workspacePath: detail.workspacePath,
      });
    };
    window.addEventListener(CHAT_PROJECT_CHANGED_EVENT, onProjectChanged);
    return () => window.removeEventListener(CHAT_PROJECT_CHANGED_EVENT, onProjectChanged);
  }, [chatId, mode]);

  const bind = useCallback(async (rootId: string | null) => {
    if (mode === 'global') {
      await callJson('/api/workspace/roots/select', {
        method: 'POST',
        body: JSON.stringify({ rootId }),
      });
      return;
    }
    if (!chatId) return;
    const res = await callJson<{ project?: SessionProject | null }>('/api/chat/session/project', {
      method: 'POST',
      body: JSON.stringify({ chatId, rootId }),
    });
    setPending(null);
    emitChatProjectChanged({
      chatId,
      workspaceRootId: res.project?.workspaceRootId ?? rootId ?? null,
      workspacePath:
        res.project?.workspacePath ??
        (rootId ? useWorkspaceProjectsStore.getState().roots.find((r) => r.id === rootId)?.path ?? null : null),
    });
  }, [chatId, mode]);

  const select = useCallback(async (rootId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'chat' && !chatId) {
        if (rootId) {
          // Sticky default before the chat exists: the first message will bind
          // the pending root, and new chats / Builds should already start there.
          // Resolve the approved root from the response (not the possibly stale
          // closure list) so a freshly-added project keeps its real path.
          const res = await callJson<{ selected?: TrustedRoot | null }>('/api/workspace/roots/select', {
            method: 'POST',
            body: JSON.stringify({ rootId }),
          });
          const root = res.selected ?? roots.find((item) => item.id === rootId) ?? null;
          setPending({ rootId, path: root?.path ?? '' });
          await load();
        } else {
          setPending(null);
        }
        return;
      }
      await bind(rootId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set the project folder.');
    } finally {
      setBusy(false);
    }
  }, [bind, chatId, load, mode, roots]);

  const rename = useCallback(async (rootId: string, label: string) => {
    const next = label.trim();
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      await useWorkspaceProjectsStore.getState().renameProject(rootId, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That project could not be renamed.');
    } finally {
      setBusy(false);
    }
  }, []);

  const remove = useCallback(async (rootId: string) => {
    setBusy(true);
    setError(null);
    try {
      await useWorkspaceProjectsStore.getState().removeProject(rootId);
      if (pending?.rootId === rootId) {
        setPending(null);
      }
      if ((project?.workspaceRootId ?? null) === rootId) {
        await bind(null);
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That project could not be removed.');
    } finally {
      setBusy(false);
    }
  }, [bind, load, pending?.rootId, project?.workspaceRootId]);

  // A folder chosen before the chat existed is bound as soon as the chat id
  // arrives (the first message creates the conversation).
  useEffect(() => {
    if (mode !== 'chat' || !chatId || loading || pendingApplied.current) return;
    const queued = readPending();
    if (!queued) return;
    pendingApplied.current = true;
    if (project?.workspaceRootId) {
      setPending(null);
      return;
    }
    void bind(queued.rootId).then(load).catch(() => {
      setError('Could not bind the folder you chose for this chat.');
    });
  }, [bind, chatId, loading, load, mode, project?.workspaceRootId]);

  const currentRootId = project?.workspaceRootId ?? pending?.rootId ?? null;
  const currentPath = project?.workspacePath ?? pending?.path ?? null;
  const currentRoot = useMemo(
    () => roots.find((root) => root.id === currentRootId) ?? null,
    [currentRootId, roots],
  );

  return {
    roots,
    defaultRoot,
    currentRootId,
    currentPath,
    currentRoot,
    pending,
    runtime,
    loading,
    busy,
    error,
    select,
    rename,
    remove,
    refresh: load,
  };
}
