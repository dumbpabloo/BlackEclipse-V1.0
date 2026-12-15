// ── Native browser bridge (app origin -> Rust shell events) ──────────────────
// App-defined Tauri commands are denied to the loopback origin, so the browser
// toolbar talks to the shell through core events, matching external.ts /
// window-glass.ts: `be-browser` out, `be-browser-state` / `be-browser-new-tab`
// / `be-browser-download` back. In a plain browser there is no bridge and the
// screen shows an honest desktop-only state.

export const BROWSER_EVENT = 'be-browser';
export const BROWSER_STATE_EVENT = 'be-browser-state';
export const BROWSER_NEW_TAB_EVENT = 'be-browser-new-tab';
export const BROWSER_DOWNLOAD_EVENT = 'be-browser-download';

export interface BrowserCommand {
  action: 'open' | 'bounds' | 'navigate' | 'back' | 'forward' | 'reload' | 'stop' | 'focus' | 'close';
  id: string;
  url?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  visible?: boolean;
  focus?: boolean;
}

export interface BrowserStateEvent {
  id?: string;
  url?: string;
  title?: string;
  loading?: boolean;
  ready?: boolean;
  error?: string;
}

export interface BrowserNewTabEvent {
  id?: string;
  url?: string;
}

type Unlisten = () => void;

type TauriEventApi = {
  emit?: (event: string, payload: unknown) => Promise<unknown> | unknown;
  listen?: (
    event: string,
    handler: (event: { payload: unknown }) => void,
  ) => Promise<Unlisten> | Unlisten;
};

type ShellBridge = {
  __TAURI__?: { event?: TauriEventApi };
  __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> | unknown };
};

function bridge(): ShellBridge | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as ShellBridge;
}

export function hasBrowserBridge(): boolean {
  const api = bridge();
  return Boolean(api?.__TAURI__?.event?.emit || api?.__TAURI_INTERNALS__?.invoke);
}

export function emitBrowser(command: BrowserCommand): boolean {
  const api = bridge();
  if (!api) return false;
  try {
    const emit = api.__TAURI__?.event?.emit;
    if (emit) {
      void Promise.resolve(emit(BROWSER_EVENT, command)).catch(() => undefined);
      return true;
    }
    const invoke = api.__TAURI_INTERNALS__?.invoke;
    if (invoke) {
      void Promise.resolve(invoke('plugin:event|emit', { event: BROWSER_EVENT, payload: command })).catch(
        () => undefined,
      );
      return true;
    }
  } catch {
    /* bridge unavailable mid-navigation */
  }
  return false;
}

/** Listen for a shell browser event. Returns a synchronous cleanup function. */
export function listenBrowser<T>(
  event: string,
  handler: (payload: T) => void,
): () => void {
  const api = bridge();
  const listen = api?.__TAURI__?.event?.listen;
  if (!listen) return () => undefined;
  let disposed = false;
  let unlisten: Unlisten | null = null;
  try {
    const pending = listen(event, (incoming) => {
      if (!disposed) handler(incoming?.payload as T);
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
