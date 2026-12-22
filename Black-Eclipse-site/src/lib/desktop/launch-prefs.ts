'use client';

// Fast launch preferences for the native shell.
//
// `keepWarm` keeps the window and server resident when the window is closed, so
// reopening (taskbar, tray, or launching the exe again) restores the existing
// WebView instantly instead of paying WebView2 creation + SPA load again.
// `autoStart` registers the shell to launch minimized at Windows sign-in.
// Transport is core Tauri events (app commands are denied to the loopback
// origin), same contract as `taskbar.ts` / `update-bridge.ts`.

import { useCallback, useEffect, useState } from 'react';
import { hasDesktopShell } from './window-glass';

export const LAUNCH_PREFS_EVENT = 'be-launch-prefs';
export const LAUNCH_PREFS_STATE_EVENT = 'be-launch-prefs-state';

export interface LaunchPrefs {
  keepWarm: boolean;
  autoStart: boolean;
}

interface LaunchPrefsPayload extends Partial<LaunchPrefs> {
  action?: 'get';
  error?: string;
}

type Unlisten = () => void;

interface Bridge {
  __TAURI__?: {
    event?: {
      emit?: (event: string, payload: unknown) => Promise<unknown>;
      listen?: (
        event: string,
        handler: (incoming: { payload: unknown }) => void,
      ) => Promise<Unlisten> | Unlisten;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: unknown) => Promise<unknown>;
  };
}

function bridge(): Bridge | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as Bridge;
}

export function emitLaunchPrefs(payload: LaunchPrefsPayload): boolean {
  const api = bridge();
  if (!api) return false;
  try {
    const emit = api.__TAURI__?.event?.emit;
    if (emit) {
      void Promise.resolve(emit(LAUNCH_PREFS_EVENT, payload)).catch(() => undefined);
      return true;
    }
    const invoke = api.__TAURI_INTERNALS__?.invoke;
    if (invoke) {
      void Promise.resolve(
        invoke('plugin:event|emit', { event: LAUNCH_PREFS_EVENT, payload }),
      ).catch(() => undefined);
      return true;
    }
  } catch {
    /* bridge unavailable mid-navigation */
  }
  return false;
}

/** Subscribe to authoritative state pushed by Rust (tray clicks + own writes). */
export function listenLaunchPrefsState(
  handler: (payload: LaunchPrefsPayload) => void,
): Unlisten {
  const api = bridge();
  const listen = api?.__TAURI__?.event?.listen;
  if (!listen) return () => undefined;
  let disposed = false;
  let unlisten: Unlisten | null = null;
  try {
    const pending = listen(LAUNCH_PREFS_STATE_EVENT, (incoming) => {
      if (!disposed) handler((incoming?.payload || {}) as LaunchPrefsPayload);
    });
    void Promise.resolve(pending)
      .then((off) => {
        if (typeof off === 'function') {
          if (disposed) off();
          else unlisten = off;
        }
      })
      .catch(() => undefined);
  } catch {
    return () => undefined;
  }
  return () => {
    disposed = true;
    try {
      unlisten?.();
    } catch {
      /* already torn down */
    }
  };
}

/**
 * Read and update the shell's launch preferences. Returns `available: false`
 * in a plain browser (or an older shell that does not answer the get request)
 * so Settings can hide the section instead of showing dead toggles.
 */
export function useLaunchPrefs(): LaunchPrefs & {
  available: boolean;
  error: string | null;
  setKeepWarm: (enabled: boolean) => void;
  setAutoStart: (enabled: boolean) => void;
} {
  const [available, setAvailable] = useState(false);
  const [prefs, setPrefs] = useState<LaunchPrefs>({ keepWarm: false, autoStart: false });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasDesktopShell()) return;
    setAvailable(true);
    let answered = false;
    // An older shell has no `be-launch-prefs` listener: hide the section
    // instead of leaving switches that appear to toggle but do nothing.
    const replyTimeout = window.setTimeout(() => {
      if (!answered) setAvailable(false);
    }, 1500);
    const off = listenLaunchPrefsState((payload) => {
      answered = true;
      window.clearTimeout(replyTimeout);
      setPrefs((prev) => ({
        keepWarm:
          typeof payload.keepWarm === 'boolean' ? payload.keepWarm : prev.keepWarm,
        autoStart:
          typeof payload.autoStart === 'boolean' ? payload.autoStart : prev.autoStart,
      }));
      setError(typeof payload.error === 'string' ? payload.error : null);
    });
    emitLaunchPrefs({ action: 'get' });
    return () => {
      window.clearTimeout(replyTimeout);
      off();
    };
  }, []);

  const setKeepWarm = useCallback((enabled: boolean) => {
    setError(null);
    setPrefs((prev) => ({ ...prev, keepWarm: enabled }));
    emitLaunchPrefs({ keepWarm: enabled });
  }, []);

  const setAutoStart = useCallback((enabled: boolean) => {
    setError(null);
    setPrefs((prev) => ({ ...prev, autoStart: enabled }));
    emitLaunchPrefs({ autoStart: enabled });
  }, []);

  return { available, ...prefs, error, setKeepWarm, setAutoStart };
}
