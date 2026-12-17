'use client';

// ── Read-only git state for the project footer ───────────────────────────────
// Fetches `GET /api/workspace/roots/<id>/git` for the project currently shown in
// the footer (`__default__` for the implicit fallback row). It is optional
// decoration: a non-repo, a missing runtime or a failed probe simply hides the
// branch chip, and stale data for a previous project is never shown.

import { useCallback, useEffect, useState } from 'react';

export interface ProjectGitInfo {
  branch: string | null;
  dirty: boolean;
  /** Real count of changed/untracked files; 0 when clean or unavailable. */
  changes: number;
  refresh: () => void;
}

interface Loaded extends ProjectGitInfo {
  key: string | null;
}

const EMPTY: Omit<Loaded, 'key'> = { branch: null, dirty: false, changes: 0, refresh: () => {} };

export function useProjectGit(projectId: string | null | undefined): ProjectGitInfo {
  const key = projectId && projectId.trim() ? projectId : null;
  const [tick, setTick] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ key: null, ...EMPTY });
  const refresh = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void fetch(`/api/workspace/roots/${encodeURIComponent(key)}/git`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { available?: boolean; branch?: string | null; dirty?: boolean; changes?: number } | null) => {
        if (cancelled) return;
        const branch = body?.available && typeof body.branch === 'string' && body.branch.trim() ? body.branch : null;
        const rawChanges = Number(body?.changes);
        const changes = body?.available && Number.isFinite(rawChanges) && rawChanges > 0 ? Math.floor(rawChanges) : 0;
        setLoaded({ key, branch, dirty: Boolean(body?.available && body.dirty), changes, refresh });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, branch: null, dirty: false, changes: 0, refresh });
      });
    return () => {
      cancelled = true;
    };
  }, [key, tick, refresh]);

  // Keep the branch honest while the window is in use: an agent can switch
  // branches between renders. Returning to the window re-probes the active project.
  useEffect(() => {
    const refreshOnFocus = () => setTick((value) => value + 1);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshOnFocus();
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  // A key change renders branch-less until the new project's probe answers;
  // that avoids flashing the previous folder's branch on the new row.
  const current = loaded.key === key;
  return {
    branch: current ? loaded.branch : null,
    dirty: current ? loaded.dirty : false,
    changes: current ? loaded.changes : 0,
    refresh,
  };
}
