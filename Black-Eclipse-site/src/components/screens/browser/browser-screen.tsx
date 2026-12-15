'use client';

// ── Eclipse Browser ──────────────────────────────────────────────────────────
// A native child webview (created by desktop/src-tauri/src/browser.rs) is
// positioned over the placeholder div below the toolbar. React owns only the
// chrome and a mirror of the shell's page state; the Rust shell is authoritative
// for the page. Overlays (dialogs, menus, settings) hide the native view because
// it paints above all DOM.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  X,
} from '@/lib/icons';
import { openExternal } from '@/lib/desktop/external';
import {
  BROWSER_DOWNLOAD_EVENT,
  BROWSER_NEW_TAB_EVENT,
  BROWSER_STATE_EVENT,
  emitBrowser,
  hasBrowserBridge,
  listenBrowser,
  type BrowserNewTabEvent,
  type BrowserStateEvent,
} from '@/lib/browser/bridge';
import {
  browserViewId,
  isEmbeddedSignInBlocked,
  normalizeBrowserUrl,
  resolveBrowserInput,
} from '@/lib/browser/url';
import { cn } from '@/lib/utils';

interface BrowserScreenProps {
  tabId: string;
  active: boolean;
  initialUrl?: string;
  initialTitle?: string;
  /** App-level overlay (settings, mobile menu) that must cover the native view. */
  occluded?: boolean;
  onMeta?: (tabId: string, patch: { url?: string; title?: string }) => void;
  onOpenTab?: (url: string) => void;
}

interface DownloadNote {
  state?: string;
  name?: string;
  success?: boolean;
  path?: string;
}

function overlayOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const nodes = document.querySelectorAll<HTMLElement>(
    '[role="dialog"],[role="alertdialog"],[data-radix-popper-content-wrapper],[data-state="open"][role="menu"],[data-state="open"][role="listbox"]',
  );
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    if (Number(style.opacity || '1') <= 0) continue;
    return true;
  }
  return false;
}

export function BrowserScreen({
  tabId,
  active,
  initialUrl,
  initialTitle,
  occluded = false,
  onMeta,
  onOpenTab,
}: BrowserScreenProps) {
  const viewId = browserViewId(tabId);
  const [available, setAvailable] = useState(false);
  const [requestedUrl, setRequestedUrl] = useState(initialUrl ?? '');
  const [currentUrl, setCurrentUrl] = useState(initialUrl ?? '');
  const [title, setTitle] = useState(initialTitle ?? '');
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState(initialUrl ?? '');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [domOccluded, setDomOccluded] = useState(false);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const shownIdRef = useRef<string | null>(null);
  const editingRef = useRef(false);
  const tabIdRef = useRef(tabId);
  const viewIdRef = useRef(viewId);
  const onMetaRef = useRef(onMeta);
  const onOpenTabRef = useRef(onOpenTab);
  const metaUrlRef = useRef(initialUrl ?? '');
  const metaTitleRef = useRef(initialTitle ?? '');
  tabIdRef.current = tabId;
  viewIdRef.current = viewId;
  onMetaRef.current = onMeta;
  onOpenTabRef.current = onOpenTab;
  editingRef.current = editing;

  useEffect(() => {
    setAvailable(hasBrowserBridge());
  }, []);

  // A different desktop tab is a different page: adopt its saved address.
  useEffect(() => {
    const url = initialUrl ?? '';
    const nextTitle = initialTitle ?? '';
    setRequestedUrl(url);
    setCurrentUrl(url);
    setTitle(nextTitle);
    setDraft(url);
    setLoading(Boolean(url));
    setError(null);
    metaUrlRef.current = url;
    metaTitleRef.current = nextTitle;
    // Only on tab switch; later prop updates are echoes of our own saves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  const persist = useCallback((patch: { url?: string; title?: string }) => {
    if (patch.url !== undefined) metaUrlRef.current = patch.url;
    if (patch.title !== undefined) metaTitleRef.current = patch.title;
    onMetaRef.current?.(tabIdRef.current, patch);
  }, []);

  // Shell -> renderer state mirror.
  useEffect(() => {
    if (!available) return;
    return listenBrowser<BrowserStateEvent>(BROWSER_STATE_EVENT, (payload) => {
      if (!payload || payload.id !== viewIdRef.current) return;
      if (payload.error) {
        setError(payload.error);
        setLoading(false);
        return;
      }
      if (typeof payload.url === 'string' && payload.url) {
        setCurrentUrl(payload.url);
        if (!editingRef.current) setDraft(payload.url);
        if (payload.url !== metaUrlRef.current) persist({ url: payload.url });
      }
      if (typeof payload.title === 'string') {
        const next = payload.title.trim();
        setTitle(next);
        if (next && next !== metaTitleRef.current) persist({ title: next });
      }
      if (typeof payload.loading === 'boolean') setLoading(payload.loading);
    });
  }, [available, persist]);

  useEffect(() => {
    if (!available) return;
    return listenBrowser<BrowserNewTabEvent>(BROWSER_NEW_TAB_EVENT, (payload) => {
      if (!payload?.url) return;
      const decision = normalizeBrowserUrl(payload.url);
      if (decision.ok && decision.url) onOpenTabRef.current?.(decision.url);
    });
  }, [available]);

  useEffect(() => {
    if (!available) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = listenBrowser<DownloadNote>(BROWSER_DOWNLOAD_EVENT, (payload) => {
      if (!payload || payload.state !== 'finished') return;
      const name = payload.name || payload.path?.split(/[\\/]/).pop() || 'file';
      setDownloadNote(payload.success === false ? `Download failed: ${name}` : `Downloaded ${name}`);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setDownloadNote(null), 5000);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [available]);

  // Hide the native page whenever a DOM overlay could cover it.
  useEffect(() => {
    if (!available || !active) {
      setDomOccluded(false);
      return;
    }
    let raf = 0;
    const check = () => {
      raf = 0;
      setDomOccluded(overlayOpen());
    };
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(check);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'class', 'style', 'hidden', 'aria-hidden'],
    });
    schedule();
    return () => {
      observer.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [available, active]);

  const sendBounds = useCallback((visible: boolean) => {
    const element = viewportRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const show = visible && rect.width >= 2 && rect.height >= 2;
    emitBrowser({
      action: 'bounds',
      id: viewIdRef.current,
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
      visible: show,
    });
  }, []);

  const shouldShow =
    available && active && !occluded && !domOccluded && Boolean(requestedUrl) && !error;

  // Position / show / hide the native view for this tab.
  useEffect(() => {
    if (!available) return;
    const id = viewIdRef.current;
    if (shownIdRef.current && shownIdRef.current !== id) {
      emitBrowser({ action: 'bounds', id: shownIdRef.current, x: 0, y: 0, width: 1, height: 1, visible: false });
      shownIdRef.current = null;
    }
    if (!shouldShow || !requestedUrl) {
      emitBrowser({ action: 'bounds', id, x: 0, y: 0, width: 1, height: 1, visible: false });
      shownIdRef.current = null;
      return;
    }
    const element = viewportRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    shownIdRef.current = id;
    emitBrowser({
      action: 'open',
      id,
      url: requestedUrl,
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible: true,
      focus: false,
    });
    let raf = 0;
    const push = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        sendBounds(true);
      });
    };
    const resizeObserver = new ResizeObserver(push);
    resizeObserver.observe(element);
    window.addEventListener('resize', push);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', push);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [available, shouldShow, requestedUrl, tabId, sendBounds]);

  // Hide when this screen unmounts.
  useEffect(() => {
    return () => {
      emitBrowser({
        action: 'bounds',
        id: viewIdRef.current,
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        visible: false,
      });
    };
  }, []);

  // Keep the address bar in sync with the page unless the person is typing.
  useEffect(() => {
    if (!editing) setDraft(currentUrl || '');
  }, [currentUrl, editing]);

  const go = useCallback(
    (raw: string) => {
      const decision = resolveBrowserInput(raw);
      if (!decision.ok || !decision.url) {
        setError(decision.error ?? 'Enter a web address or search.');
        return;
      }
      setError(null);
      setTitle('');
      setCurrentUrl(decision.url);
      setDraft(decision.url);
      persist({ url: decision.url, title: '' });
      setLoading(true);
      // Existing views navigate in place; a fresh tab is created by the bounds
      // effect below when `requestedUrl` changes.
      if (requestedUrl) {
        emitBrowser({ action: 'navigate', id: viewIdRef.current, url: decision.url });
      }
      setRequestedUrl(decision.url);
    },
    [persist, requestedUrl],
  );

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    go(draft);
    (event.currentTarget.querySelector('input') as HTMLInputElement | null)?.blur();
  };

  if (!available) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <div className="glass-card max-w-md rounded-2xl border border-white/10 p-6 text-center">
          <Globe size={28} className="mx-auto mb-3 text-muted-foreground/70" />
          <h2 className="text-sm font-semibold text-foreground">Eclipse Browser</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            The native browser runs inside the Black Eclipse desktop app. Open Eclipse on your
            computer to use it here.
          </p>
        </div>
      </div>
    );
  }

  const secure = currentUrl.startsWith('https://');
  const signInBlocked = isEmbeddedSignInBlocked(currentUrl);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <form
        onSubmit={onSubmit}
        className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 bg-white/[0.03] px-3 backdrop-blur-xl"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Back"
            title="Back"
            disabled={!currentUrl}
            onClick={() => emitBrowser({ action: 'back', id: viewId })}
            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20 disabled:opacity-30"
          >
            <ArrowLeft size={16} />
          </button>
          <button
            type="button"
            aria-label="Forward"
            title="Forward"
            disabled={!currentUrl}
            onClick={() => emitBrowser({ action: 'forward', id: viewId })}
            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20 disabled:opacity-30"
          >
            <ArrowRight size={16} />
          </button>
          <button
            type="button"
            aria-label={loading ? 'Stop loading' : 'Reload'}
            title={loading ? 'Stop' : 'Reload'}
            disabled={!currentUrl}
            onClick={() => emitBrowser({ action: loading ? 'stop' : 'reload', id: viewId })}
            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20 disabled:opacity-30"
          >
            {loading ? <X size={16} /> : <RefreshCw size={16} />}
          </button>
        </div>

        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-2 focus-within:border-primary/40">
          {secure ? (
            <Lock size={16} className="shrink-0 text-muted-foreground" aria-label="Secure connection" />
          ) : (
            <Globe size={16} className="shrink-0 text-muted-foreground" aria-label="Web address" />
          )}
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => {
              setEditing(true);
              event.currentTarget.select();
            }}
            onBlur={() => setEditing(false)}
            placeholder="Search or enter address"
            aria-label="Address bar"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
          />
          {loading && <Loader2 size={14} className="shrink-0 animate-spin text-muted-foreground" />}
          {title && (
            <span className="hidden max-w-[30%] shrink-0 truncate text-xs text-muted-foreground sm:block">
              {title}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-label="Open in your browser"
          title="Open in your browser"
          disabled={!currentUrl}
          onClick={() => currentUrl && openExternal(currentUrl)}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20 disabled:opacity-30"
        >
          <ExternalLink size={16} />
        </button>
      </form>

      {error && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-300">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words leading-5">{error}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setError(null)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-rose-300 transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {signInBlocked && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
          <AlertTriangle size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 leading-5">
            Google blocks sign-in inside app browsers. Open this page in your main browser to sign in.
          </span>
          <button
            type="button"
            onClick={() => openExternal(currentUrl)}
            className="h-7 shrink-0 rounded-md border border-amber-500/20 bg-amber-500/10 px-2 font-medium text-amber-100 transition-colors hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20"
          >
            Open in browser
          </button>
        </div>
      )}

      {downloadNote && (
        <div className="shrink-0 border-b border-emerald-500/20 bg-emerald-500/5 px-3 py-1 text-[11px] text-emerald-200">
          {downloadNote}
        </div>
      )}

      <div ref={viewportRef} className={cn('relative min-h-0 flex-1 overflow-hidden bg-[#0b0c0d]')}>
        {!requestedUrl && (
          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
            <div className="glass-card max-w-md rounded-2xl border border-white/10 p-6">
              <Globe size={30} className="mx-auto mb-3 text-muted-foreground/70" />
              <h2 className="text-sm font-semibold text-foreground">Eclipse Browser</h2>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                Search the web or open an address in the bar above. For signing in to sites that
                block app browsers, use <span className="text-foreground/80">Open in your browser</span>.
              </p>
            </div>
          </div>
        )}
        {requestedUrl && loading && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Loader2 size={20} className="animate-spin text-muted-foreground/40" />
          </div>
        )}
      </div>
    </div>
  );
}
