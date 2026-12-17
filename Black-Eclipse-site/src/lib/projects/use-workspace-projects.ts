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
  runtime?: ProjectRuntime;
  project?: SessionProject | null;
}

const PENDING_KEY = 'eclipse.pendingProjectRoot';

function readPending(): PendingProject | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PENDING_KEY) || 'null') as Partial<PendingProject> | null;
    if (!parsed || typeof parsed.rootId !== 'string' || typeof parsed.path !== 'string') return null;
    return { rootId: parsed.rootId, path: parsed.path };
  } catch {
    return null;
  }
}

function writePending(value: PendingProject | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) window.localStorage.setItem(PENDING_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(PENDING_KEY);
  } catch {
    /* storage unavailable — the choice simply stays in memory */
  }
}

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
  const [roots, setRoots] = useState<TrustedRoot[]>([]);
  const [defaultRoot, setDefaultRoot] = useState<string | null>(null);
  const [project, setProject] = useState<SessionProject | null>(null);
  const [pending, setPending] = useState<PendingProject | null>(null);
  const [runtime, setRuntime] = useState<ProjectRuntime>('ready');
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
        setProject(data.project ?? null);
        setRoots(Array.isArray(data.roots) ? data.roots : []);
        setDefaultRoot(typeof data.defaultRoot === 'string' ? data.defaultRoot : null);
        setRuntime(data.runtime ?? 'ready');
      } else {
        const data = await callJson<RootsResponse>('/api/workspace/roots');
        const nextRoots = Array.isArray(data.roots) ? data.roots : [];
        setRoots(nextRoots);
        setDefaultRoot(typeof data.defaultRoot === 'string' ? data.defaultRoot : null);
        setRuntime('ready');
        if (mode === 'global') {
          const selected = nextRoots.find((root) => root.selected) ?? null;
          setProject(
            selected
              ? { workspaceRootId: selected.id, workspacePath: selected.path }
              : null,
          );
        } else {
          setPending(readPending());
        }
      }
      setError(null);
    } catch (err) {
      setRuntime('error');
      setError(err instanceof Error ? err.message : null);
    } finally {
      setLoading(false);
    }
  }, [chatId, mode]);

  useEffect(() => {
    pendingApplied.current = false;
    void load();
  }, [load]);

  const bind = useCallback(async (rootId: string | null) => {
    if (mode === 'global') {
      await callJson('/api/workspace/roots/select', {
        method: 'POST',
        body: JSON.stringify({ rootId }),
      });
      return;
    }
    if (!chatId) return;
    await callJson('/api/chat/session/project', {
      method: 'POST',
      body: JSON.stringify({ chatId, rootId }),
    });
    writePending(null);
    setPending(null);
  }, [chatId, mode]);

  const select = useCallback(async (rootId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'chat' && !chatId) {
        if (rootId) {
          const root = roots.find((item) => item.id === rootId);
          const value = { rootId, path: root?.path ?? '' };
          writePending(value);
          setPending(value);
          // Sticky default before the chat exists: the first message will bind
          // the pending root, and new chats / Builds should already start there.
          await callJson('/api/workspace/roots/select', {
            method: 'POST',
            body: JSON.stringify({ rootId }),
          });
          await load();
        } else {
          writePending(null);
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
      const body = await callJson<{ root: TrustedRoot }>(
        `/api/workspace/roots/${encodeURIComponent(rootId)}`,
        { method: 'PATCH', body: JSON.stringify({ label: next }) },
      );
      setRoots((prev) => prev.map((root) => (root.id === rootId ? body.root : root)));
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
      await callJson(`/api/workspace/roots/${encodeURIComponent(rootId)}`, { method: 'DELETE' });
      setRoots((prev) => prev.filter((root) => root.id !== rootId));
      if (pending?.rootId === rootId) {
        writePending(null);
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
      writePending(null);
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
