'use client';

// Research Mode strip state: polls `/api/autonomy/research/sessions/{id}` while
// the chat is open (5s active / 15s hidden), and exposes operator start/pause/
// resume/stop actions. Runtime state stays authoritative on Python.

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  getResearchStatus,
  pauseResearch,
  resumeResearch,
  startResearch,
  stopResearch,
  type ResearchStatusView,
  type StartResearchPayload,
} from '@/lib/harness/clients/research-browser';
import { onResearchChanged } from '@/lib/harness/research-events';

const ACTIVE_POLL_MS = 5_000;
const IDLE_POLL_MS = 15_000;

export function useResearchWatch(sessionId: string | null | undefined) {
  const [state, setState] = useState<ResearchStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionRef = useRef<string | null>(sessionId ?? null);
  const statusRef = useRef<ResearchStatusView | null>(null);
  sessionRef.current = sessionId ?? null;
  statusRef.current = state;

  const refresh = useCallback(async (id?: string | null) => {
    const target = id ?? sessionRef.current;
    if (!target) return null;
    try {
      const next = await getResearchStatus(target);
      if (sessionRef.current === target) {
        setState(next);
        setError(null);
      }
      return next;
    } catch (err) {
      if (sessionRef.current === target) {
        setError(err instanceof Error ? err.message : 'Research Mode unavailable');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    setState(null);
    setError(null);
    if (!sessionId) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      if (stopped) return;
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        await refresh(sessionId);
      }
      if (!stopped) {
        const current = statusRef.current?.session;
        const active = current ? ['active', 'paused'].includes(current.status) : false;
        timer = window.setTimeout(() => void poll(), active ? ACTIVE_POLL_MS : IDLE_POLL_MS);
      }
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
    // Poll interval depends on status; restart only when session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, refresh]);

  // A `/research` command or another pane's control refreshes immediately.
  useEffect(() => {
    return onResearchChanged(() => {
      if (sessionRef.current) void refresh();
    });
  }, [refresh]);

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Research Mode request failed');
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const start = useCallback(async (payload: StartResearchPayload) => {
    const id = sessionRef.current;
    if (!id) return;
    await run(() => startResearch(id, payload));
  }, [run]);

  const pause = useCallback(async () => {
    const id = sessionRef.current;
    if (!id) return;
    await run(() => pauseResearch(id));
  }, [run]);

  const resume = useCallback(async () => {
    const id = sessionRef.current;
    if (!id) return;
    await run(() => resumeResearch(id));
  }, [run]);

  const stop = useCallback(async (reason = 'operator stopped') => {
    const id = sessionRef.current;
    if (!id) return;
    await run(() => stopResearch(id, reason));
  }, [run]);

  return { state, error, busy, refresh, start, pause, resume, stop };
}
