'use client';

/**
 * Unified sandboxed visual iframe host (`EclipseVisualFrame`).
 *
 * Supports signed-URL tool-published visuals (`visual_render`) with:
 * - Pre-paint `#be-theme` URL fragment + live `postMessage` theme sync
 * - 80–20,000 px dynamic sizing with 4-flip/1s oscillation guard
 * - Width-keyed LRU `localStorage` height recall (`be:visual-heights:v1`)
 * - Selection -> Quote menu, safe `open-link` (focus + userActivation),
 *   image lightbox modal, and view-only shortcut allowlist
 * - Tamper-resistant host provenance badge outside the iframe
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, X } from '@/lib/icons';
import { createHeightFollower } from '@/lib/interactive/height';
import { parseInteractiveUrl } from '@/lib/interactive/actions';
import { openExternal } from '@/lib/desktop/external';
import { useThemeStore } from '@/lib/theme/store';
import { cn } from '@/lib/utils';
import {
  VISUAL_HEIGHT_MAX,
  VISUAL_HEIGHT_MIN,
  getCachedVisualHeight,
  recordCachedVisualHeight,
  type VisualHeightSample,
} from '@/lib/visuals/height-cache';
import { appendVisualThemeFragment, readVisualThemePayload } from '@/lib/visuals/theme-bridge';
import { parseAllowedVisualShortcut } from '@/lib/visuals/shortcuts';
import { VisualProvenanceBadge, type VisualProvenance } from './visual-provenance-badge';
import { EclipseVisualDialog } from './eclipse-visual-dialog';
import { VisualSelectionMenu } from './visual-selection-menu';

export interface EclipseVisualFrameProps {
  id: string;
  title: string;
  url: string;
  initialHeight?: number;
  heights?: VisualHeightSample[];
  provenance: VisualProvenance;
  dataSources?: string[];
  highlighted?: boolean;
  onQuote?: (text: string, sourceTitle: string) => void;
  onShortcut?: (shortcut: 'escape' | 'find' | 'command' | 'sidebar' | 'workbench') => void;
  className?: string;
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const HEADER_OFFSET_PX = 34;

function urlNeedsRefresh(url: string): boolean {
  try {
    const exp = Number(new URL(url, 'http://localhost').searchParams.get('exp') || 0);
    return !Number.isFinite(exp) || exp <= 0 || exp * 1000 - Date.now() <= REFRESH_MARGIN_MS;
  } catch {
    return true;
  }
}

function makeNonce(id: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${id}:${rand}`;
}

export function EclipseVisualFrame({
  id,
  title,
  url,
  initialHeight = 420,
  heights,
  provenance,
  dataSources,
  highlighted = false,
  onQuote,
  onShortcut,
  className,
}: EclipseVisualFrameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const fullscreenFrameRef = useRef<HTMLIFrameElement | null>(null);
  const followerRef = useRef<ReturnType<typeof createHeightFollower> | null>(null);
  if (followerRef.current === null) {
    followerRef.current = createHeightFollower({
      min: VISUAL_HEIGHT_MIN,
      max: VISUAL_HEIGHT_MAX,
    });
  }
  const nonceRef = useRef<string>('');
  if (!nonceRef.current) nonceRef.current = makeNonce(id);
  const nonce = nonceRef.current;

  const inlineLoadedRef = useRef(false);
  const inlineActiveRef = useRef(true);
  const fullscreenLoadedRef = useRef(false);
  const fullscreenActiveRef = useRef(true);

  const [width, setWidth] = useState(728);
  const [height, setHeight] = useState(() =>
    getCachedVisualHeight(id, 728, heights, initialHeight),
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [selection, setSelection] = useState<{
    text: string;
    rect: { left: number; top: number; bottom: number } | null;
  } | null>(null);
  const [lightbox, setLightbox] = useState<{
    gallery: Array<{ src: string; alt: string }>;
    index: number;
  } | null>(null);

  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);
  const [freshUrl, setFreshUrl] = useState<string | null>(() => (urlNeedsRefresh(url) ? null : url));
  const [refreshError, setRefreshError] = useState(false);

  useEffect(() => {
    let live = true;
    setRefreshError(false);
    if (!urlNeedsRefresh(url)) {
      setFreshUrl(url);
      return () => {
        live = false;
      };
    }
    // Never mount an expired signed URL: wait for the operator-gated refresh so
    // the frame paints once instead of flashing a 403 document.
    setFreshUrl(null);
    if (typeof fetch !== 'function' || !url) {
      setRefreshError(true);
      return () => {
        live = false;
      };
    }
    void fetch(`/api/visuals/${encodeURIComponent(id)}/refresh`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!live) return;
        const next = data?.visualRender?.url;
        if (typeof next === 'string' && next) setFreshUrl(next);
        else setRefreshError(true);
      })
      .catch(() => {
        if (live) setRefreshError(true);
      });
    return () => {
      live = false;
    };
  }, [id, url]);

  const srcWithTheme = useMemo(
    () =>
      freshUrl
        ? appendVisualThemeFragment(freshUrl, { ...readVisualThemePayload(), nonce })
        : null,
    // Only recompute the initial fragment when the URL changes; live theme
    // changes travel via postMessage below without reloading the iframe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [freshUrl, nonce],
  );

  // Reset per-document lifecycle + height follower whenever the document changes.
  useEffect(() => {
    if (!srcWithTheme) return;
    inlineLoadedRef.current = false;
    inlineActiveRef.current = true;
    followerRef.current?.reset();
    setSelection(null);
  }, [srcWithTheme]);

  useEffect(() => {
    if (fullscreen) {
      fullscreenLoadedRef.current = false;
      fullscreenActiveRef.current = true;
    }
  }, [fullscreen]);

  // Measure host width and recall cached/interpolated height
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (!w || !Number.isFinite(w)) return;
      setWidth(w);
      setHeight(getCachedVisualHeight(id, w, heights, initialHeight));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, heights, initialHeight]);

  const postTheme = useCallback(
    (frame: HTMLIFrameElement | null) => {
      const win = frame?.contentWindow;
      if (!win) return;
      win.postMessage(
        {
          jsonrpc: '2.0',
          method: 'ui/notifications/host-context-changed',
          params: { ...readVisualThemePayload(), nonce },
        },
        '*',
      );
    },
    [nonce],
  );

  // Live theme sync via postMessage (no iframe reload)
  useEffect(() => {
    if (inlineActiveRef.current) postTheme(iframeRef.current);
    if (fullscreenActiveRef.current) postTheme(fullscreenFrameRef.current);
  }, [activeTheme, postTheme]);

  const onFrameLoad = useCallback(
    (
      frame: HTMLIFrameElement | null,
      loadedRef: React.MutableRefObject<boolean>,
      activeRef: React.MutableRefObject<boolean>,
    ) => {
      if (loadedRef.current) {
        // A load after the initial document means the frame navigated/reloaded
        // away from our sandboxed visual; stop trusting its messages.
        activeRef.current = false;
        setSelection(null);
        return;
      }
      loadedRef.current = true;
      activeRef.current = true;
      postTheme(frame);
    },
    [postTheme],
  );

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const inlineWin = iframeRef.current?.contentWindow;
      const fullWin = fullscreenFrameRef.current?.contentWindow;
      const fromInline = Boolean(inlineWin && ev.source === inlineWin);
      const fromFull = Boolean(fullWin && ev.source === fullWin);
      if (!fromInline && !fromFull) return;
      if (fromInline && !inlineActiveRef.current) return;
      if (fromFull && !fullscreenActiveRef.current) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.nonce !== nonce) return;
      const sourceFrame = fromFull ? fullscreenFrameRef.current : iframeRef.current;

      if (msg.type === 'be/notifications/stopped') {
        if (fromFull) fullscreenActiveRef.current = false;
        else inlineActiveRef.current = false;
        return;
      }

      if (msg.method === 'ui/notifications/size-changed') {
        if (fromFull) return;
        const h = msg.params?.height;
        const w = typeof msg.params?.width === 'number' ? msg.params.width : width;
        if (typeof h === 'number' && Number.isFinite(h)) {
          const now = Number.isFinite(ev.timeStamp) ? ev.timeStamp : performance.now();
          const next = followerRef.current!.next(h, now);
          setHeight(next);
          recordCachedVisualHeight(id, w, next);
        }
        return;
      }

      if (msg.type === 'be/notifications/selection') {
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 8000) : '';
        setSelection(text ? { text, rect: msg.rect ?? null } : null);
        return;
      }

      if (msg.type === 'be/notifications/open-link') {
        const safe = parseInteractiveUrl(msg.url);
        if (!safe) return;
        const active = document.activeElement === sourceFrame;
        const activated =
          typeof navigator === 'undefined' || navigator.userActivation?.isActive !== false;
        if (!active || !activated) return;
        if (!openExternal(safe)) window.open(safe, '_blank', 'noopener,noreferrer');
        return;
      }

      if (msg.type === 'be/notifications/open-image') {
        const active = document.activeElement === sourceFrame;
        if (!active) return;
        const gallery = Array.isArray(msg.gallery)
          ? msg.gallery
              .filter(
                (item: unknown): item is { src: string; alt: string } =>
                  Boolean(item) &&
                  typeof (item as { src?: unknown }).src === 'string' &&
                  /^(https?:|data:image\/|blob:)/i.test((item as { src: string }).src),
              )
              .slice(0, 30)
          : [];
        if (gallery.length > 0) {
          const idx = typeof msg.index === 'number' ? Math.max(0, Math.min(gallery.length - 1, msg.index)) : 0;
          setLightbox({ gallery, index: idx });
        }
        return;
      }

      if (msg.type === 'be/notifications/keydown') {
        const shortcut = parseAllowedVisualShortcut(msg);
        if (!shortcut) return;
        if (shortcut === 'escape' && lightbox) {
          setLightbox(null);
          return;
        }
        if (shortcut === 'escape' && fullscreen) {
          setFullscreen(false);
          return;
        }
        onShortcut?.(shortcut);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [id, width, nonce, fullscreen, lightbox, onShortcut]);

  const dismissSelection = useCallback(() => setSelection(null), []);

  const handleInlineLoad = useCallback(
    () => onFrameLoad(iframeRef.current, inlineLoadedRef, inlineActiveRef),
    [onFrameLoad],
  );
  const handleFullscreenLoad = useCallback(
    () => onFrameLoad(fullscreenFrameRef.current, fullscreenLoadedRef, fullscreenActiveRef),
    [onFrameLoad],
  );

  const body = srcWithTheme ? (
    <iframe
      ref={iframeRef}
      src={srcWithTheme}
      title={title}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      allow="fullscreen"
      className="block w-full border-0 bg-transparent"
      style={{ height }}
      onLoad={handleInlineLoad}
    />
  ) : (
    <div
      className="flex items-center justify-center px-4 text-center text-xs text-muted-foreground"
      style={{ height: Math.min(height, 240) }}
      role="status"
    >
      {refreshError ? 'This visual could not be refreshed. Try reloading the conversation.' : 'Loading visual…'}
    </div>
  );

  return (
    <div
      ref={containerRef}
      data-visual-id={id}
      className={cn(
        'glass-card-subtle relative w-full overflow-hidden rounded-xl border border-white/10 transition-shadow',
        highlighted && 'ring-2 ring-primary',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-medium text-foreground/90">{title}</span>
          <VisualProvenanceBadge provenance={provenance} dataSources={dataSources} />
        </div>
        <button
          type="button"
          onClick={() => setFullscreen(true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-white/5 hover:text-foreground cursor-pointer"
          aria-label="Open visual fullscreen"
        >
          <Maximize2 size={11} />
          <span>Expand</span>
        </button>
      </div>

      {selection && onQuote && (
        <VisualSelectionMenu
          text={selection.text}
          rect={
            selection.rect
              ? { ...selection.rect, bottom: selection.rect.bottom + HEADER_OFFSET_PX }
              : null
          }
          onQuote={(text) => onQuote(text, title)}
          onDismiss={dismissSelection}
        />
      )}

      {body}

      <EclipseVisualDialog
        open={fullscreen}
        title={title}
        provenance={provenance}
        dataSources={dataSources}
        onClose={() => setFullscreen(false)}
      >
        {() =>
          srcWithTheme ? (
            <iframe
              ref={fullscreenFrameRef}
              src={srcWithTheme}
              title={`${title} (fullscreen)`}
              sandbox="allow-scripts allow-forms"
              referrerPolicy="no-referrer"
              className="block w-full border-0 bg-transparent"
              style={{ height: Math.max(height, 560) }}
              onLoad={handleFullscreenLoad}
            />
          ) : (
            <div className="flex items-center justify-center p-10 text-xs text-muted-foreground">
              {refreshError ? 'This visual could not be refreshed.' : 'Loading visual…'}
            </div>
          )
        }
      </EclipseVisualDialog>

      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          className="fixed inset-0 z-[140] flex items-center justify-center bg-black/85 p-6 backdrop-blur-md"
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            onClick={() => setLightbox(null)}
            className="absolute right-4 top-4 rounded-full border border-white/20 bg-black/60 p-2 text-white hover:bg-black/80 cursor-pointer"
            aria-label="Close image preview"
          >
            <X size={16} />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightbox.gallery[lightbox.index]?.src}
            alt={lightbox.gallery[lightbox.index]?.alt || title}
            className="max-h-[88vh] max-w-[90vw] rounded-lg object-contain"
            onClick={(ev) => ev.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
