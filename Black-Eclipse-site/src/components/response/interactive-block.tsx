'use client';

// ── InteractiveBlock — a model-authored mini-app, running sandboxed ──────────
//
// The card owns the lifecycle: compose the document, load an optional market
// series through the host, mount the sandboxed frame, and show honest states.
// The widget itself is untrusted; this component never touches its DOM.
//
// The app owns its palette; the shell sets only structural defaults. The host's
// theme/locale/motion travel as `Eclipse.context`, and visibility (off-screen or
// hidden tab) as `Eclipse.visible` so animations can stop.
//
// Surface controls: reload, download the composed HTML, an editable source
// panel (html/css/js, applied through the same sandbox), and a full page view
// (focus-trapped, Escape to exit) plus a drag/keyboard resize handle whose
// height is remembered per app.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Check,
  Code,
  Copy,
  Download,
  Link2,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  RotateCcw,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { composeInteractiveDocument, type InteractiveContext } from '@/lib/interactive/document';
import { readHostInteractiveContext } from '@/lib/interactive/host-context';
import {
  loadInteractiveDataset,
  staticDatasetEnvelope,
  type InteractiveDatasetEnvelope,
} from '@/lib/interactive/dataset';
import type { InteractiveBlock as InteractiveBlockData } from '@/lib/response/blocks/interactive';
import { appUrl } from '@/lib/response/share';
import { saveDownloadViaShell } from '@/lib/desktop/download';
import { openExternal } from '@/lib/desktop/external';
import { useThemeStore } from '@/lib/theme/store';
import {
  clampInteractiveHeight,
  INTERACTIVE_MAX_HEIGHT as MAX_HEIGHT,
  INTERACTIVE_MIN_HEIGHT as MIN_HEIGHT,
} from '@/lib/interactive/height';
import { InteractiveFrame } from './interactive-frame';
import {
  INTERACTIVE_SOURCE_PARTS,
  InteractiveSourceEditor,
  type InteractiveSourcePart,
} from './interactive-source-editor';

// ── Local source editing ────────────────────────────────────────────────────
// The card shows the app's OWN parts (html/css/js), not the composed document
// with the injected CSP + runtime, so the panel is the code the model wrote.
// Applying re-runs it through the same composer and the same sandbox, so an
// edit has no more reach than the generated code did. Edits are a local
// authoring scratchpad: they are kept per card on this device and never rewrite
// the tool file the agent saved.
interface InteractiveSource {
  html: string;
  css: string;
  js: string;
}

interface StoredSource {
  draft: InteractiveSource;
  applied: InteractiveSource;
}

function sameSource(a: InteractiveSource, b: InteractiveSource): boolean {
  return a.html === b.html && a.css === b.css && a.js === b.js;
}

function sourceStorageKey(key: string): string {
  return `be:interactive-source:${key}`;
}

function asSource(value: unknown): InteractiveSource | null {
  if (!value || typeof value !== 'object') return null;
  const next = value as Partial<InteractiveSource>;
  if (typeof next.html !== 'string') return null;
  return {
    html: next.html,
    css: typeof next.css === 'string' ? next.css : '',
    js: typeof next.js === 'string' ? next.js : '',
  };
}

function readStoredSource(key: string): StoredSource | null {
  try {
    const raw = globalThis.localStorage?.getItem(sourceStorageKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { draft?: unknown; applied?: unknown };
    const draft = asSource(parsed?.draft);
    if (!draft) return null;
    return { draft, applied: asSource(parsed?.applied) ?? draft };
  } catch {
    return null;
  }
}

function writeStoredSource(key: string, value: StoredSource): void {
  try {
    globalThis.localStorage?.setItem(sourceStorageKey(key), JSON.stringify(value));
  } catch {
    /* storage is optional */
  }
}

function clampHeight(value: number | undefined): number {
  return clampInteractiveHeight(value ?? NaN, 420);
}

function makeNonce(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replace(/-/g, '');
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function readStoredHeight(key: string): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? clampHeight(value) : null;
  } catch {
    return null;
  }
}

function writeStoredHeight(key: string, value: number): void {
  try {
    globalThis.localStorage?.setItem(key, String(value));
  } catch {
    /* storage is optional */
  }
}

function datasetLabel(envelope: InteractiveDatasetEnvelope): string | null {
  if (envelope.status !== 'ready' || envelope.bars.length === 0) return null;
  const asOf = envelope.asOf ? `${envelope.stale ? 'stale · ' : ''}${envelope.asOf}` : null;
  return [envelope.source, envelope.interval, asOf].filter(Boolean).join(' · ');
}

export function InteractiveBlock({
  block,
  onFollowup,
}: {
  block: InteractiveBlockData;
  onFollowup?: (prompt: string) => void;
}) {
  const seed = useMemo(
    () => block.id || `${block.title ?? ''}:${block.html.length}`,
    [block.id, block.title, block.html.length],
  );
  const storageKey = `be:interactive-height:${seed}`;

  const [nonce, setNonce] = useState(makeNonce);
  const [reloadKey, setReloadKey] = useState(0);
  const [height, setHeight] = useState(() => readStoredHeight(storageKey) ?? clampHeight(block.height));
  const [full, setFull] = useState(false);
  const [ready, setReady] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [context, setContext] = useState<InteractiveContext>(readHostInteractiveContext);
  const [intersecting, setIntersecting] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const [envelope, setEnvelope] = useState<InteractiveDatasetEnvelope>(() =>
    block.dataset ? { status: 'loading' } : staticDatasetEnvelope(),
  );

  // The model's version is the baseline for "Reset"; `source` is the editable
  // draft and `applied` is what the frame is actually running.
  const original = useMemo(
    () => ({ html: block.html, css: block.css ?? '', js: block.js ?? '' }),
    [block.html, block.css, block.js],
  );
  const [source, setSource] = useState<InteractiveSource>(
    () => readStoredSource(seed)?.draft ?? original,
  );
  const [applied, setApplied] = useState<InteractiveSource>(
    () => readStoredSource(seed)?.applied ?? original,
  );
  const [part, setPart] = useState<InteractiveSourcePart>('html');

  const sectionRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragHeightRef = useRef(height);
  // A remembered manual height means the reader already sized this card.
  const userResizedRef = useRef(readStoredHeight(storageKey) !== null);
  // Latest resolved tokens for the next composed document (reload/full-page).
  // Live theme changes still travel by postMessage without remounting the app.
  const contextRef = useRef(context);
  contextRef.current = context;

  const dataKey = useMemo(() => JSON.stringify(block.data ?? null), [block.data]);
  const datasetKey = block.dataset ? JSON.stringify(block.dataset) : '';
  // Re-read tokens when the theme store applies a custom/preview theme; the
  // root attribute observer below catches class/style writes from other stores
  // (chart palette, background, reduced motion) without watching all of <head>.
  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);

  const refreshContext = useCallback(() => {
    const next = readHostInteractiveContext();
    setContext((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  // Theme-store writes (including live preview drags) only re-read tokens; the
  // observers/listeners below are not torn down and recreated on each change.
  useEffect(() => {
    refreshContext();
  }, [activeTheme, refreshContext]);

  // Follow root class/style writes from other stores + reduced-motion/focus.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    refreshContext();
    const observer = new MutationObserver(refreshContext);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    const motion =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    motion?.addEventListener?.('change', refreshContext);
    window.addEventListener('focus', refreshContext);
    return () => {
      observer.disconnect();
      motion?.removeEventListener?.('change', refreshContext);
      window.removeEventListener('focus', refreshContext);
    };
  }, [refreshContext]);

  // Pause the app when the tab is hidden.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const update = () => setTabVisible(document.visibilityState !== 'hidden');
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  // Pause the app when the card scrolls out of view.
  useEffect(() => {
    if (full || typeof IntersectionObserver === 'undefined') {
      setIntersecting(true);
      return;
    }
    const node = sectionRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setIntersecting(entry?.isIntersecting ?? true),
      { threshold: 0.01 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [full]);

  useEffect(() => {
    if (!block.dataset) {
      setEnvelope(staticDatasetEnvelope());
      return;
    }

    const controller = new AbortController();
    setEnvelope({ status: 'loading' });
    loadInteractiveDataset(block.dataset, { signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) setEnvelope(next);
    });
    return () => controller.abort();
    // `datasetKey` is the stable serialization of `block.dataset`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetKey]);

  const doc = useMemo(
    () =>
      composeInteractiveDocument({
        html: applied.html,
        css: applied.css,
        js: applied.js,
        data: block.data,
        context: contextRef.current,
        nonce,
      }),
    // `dataKey` is the stable serialization of `block.data`; `contextRef`
    // supplies the latest tokens whenever a reload/full-page remount composes
    // a fresh document. `full` is included so entering/exiting full page never
    // paints with tokens from an earlier theme switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applied, dataKey, nonce, full],
  );

  // A different card must not inherit the previous card's edits.
  useEffect(() => {
    const next = readStoredSource(seed);
    const base = { html: block.html, css: block.css ?? '', js: block.js ?? '' };
    setSource(next?.draft ?? base);
    setApplied(next?.applied ?? base);
    setReady(false);
    setStopped(false);
    setRuntimeError(null);
    userResizedRef.current = readStoredHeight(storageKey) !== null;
    setHeight(readStoredHeight(storageKey) ?? clampHeight(block.height));
    // `block` is the model's source for this seed, so only the seed matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  // Keep the draft on this device (debounced, so typing does not hammer
  // localStorage) — reopening the conversation restores work in progress.
  useEffect(() => {
    const timer = setTimeout(() => writeStoredSource(seed, { draft: source, applied }), 400);
    return () => clearTimeout(timer);
  }, [source, applied, seed]);

  const applySource = useCallback(() => {
    setApplied(source);
    writeStoredSource(seed, { draft: source, applied: source });
    setNonce(makeNonce());
    setReady(false);
    setStopped(false);
    setRuntimeError(null);
  }, [source, seed]);

  const resetSource = useCallback(() => {
    setSource(original);
    setApplied(original);
    try {
      globalThis.localStorage?.removeItem(sourceStorageKey(seed));
    } catch {
      /* storage is optional */
    }
    setNonce(makeNonce());
    setReady(false);
    setStopped(false);
    setRuntimeError(null);
  }, [original, seed]);

  const onFrameReady = useCallback(() => {
    setReady(true);
    setStopped(false);
  }, []);

  const onFrameStopped = useCallback(() => {
    setReady(false);
    setStopped(true);
  }, []);

  const exitFull = useCallback(() => setFull(false), []);

  const openVisualLink = useCallback((url: string) => {
    if (openExternal(url)) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const dirty = !sameSource(applied, source);
  const edited = !sameSource(applied, original);

  const onResize = useCallback((next: number) => {
    // Once the reader drags/keys a height, auto-fit must not overwrite it.
    if (userResizedRef.current) return;
    setHeight((current) => (Math.abs(current - next) > 2 ? next : current));
  }, []);

  const ignoreResize = useCallback(() => undefined, []);

  const reload = useCallback(() => {
    setNonce(makeNonce());
    setReloadKey((key) => key + 1);
    setReady(false);
    setStopped(false);
    setRuntimeError(null);
    setHeight(readStoredHeight(storageKey) ?? clampHeight(block.height));
    if (block.dataset) {
      setEnvelope({ status: 'loading' });
      loadInteractiveDataset(block.dataset).then(setEnvelope);
    }
  }, [block.dataset, block.height, storageKey]);

  // A fresh frame (reload / full-page toggle) starts hidden until it is ready.
  useEffect(() => {
    setReady(false);
  }, [nonce, reloadKey, full]);

  // Full page: lock the page scroll, trap Tab, restore focus/scroll on close.
  useEffect(() => {
    if (!full || typeof document === 'undefined') return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    const scrollY = window.scrollY;
    document.body.style.overflow = 'hidden';
    const dialog = dialogRef.current;
    dialog?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFull(false);
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute('disabled'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      window.scrollTo(0, scrollY);
      previouslyFocused?.focus?.();
    };
  }, [full]);

  const beginResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      userResizedRef.current = true;
      const startY = event.clientY;
      const startHeight = height;
      dragHeightRef.current = startHeight;
      const move = (moveEvent: PointerEvent) => {
        const next = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(startHeight + moveEvent.clientY - startY)));
        dragHeightRef.current = next;
        setHeight(next);
      };
      const end = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        writeStoredHeight(storageKey, dragHeightRef.current);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
    [height, storageKey],
  );

  const onHandleKey = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      userResizedRef.current = true;
      const next = Math.max(
        MIN_HEIGHT,
        Math.min(MAX_HEIGHT, height + (event.key === 'ArrowDown' ? 24 : -24)),
      );
      setHeight(next);
      writeStoredHeight(storageKey, next);
    },
    [height, storageKey],
  );

  const resetHeight = useCallback(() => {
    const next = clampHeight(block.height);
    userResizedRef.current = false;
    setHeight(next);
    try {
      globalThis.localStorage?.removeItem(storageKey);
    } catch {
      /* storage is optional */
    }
  }, [block.height, storageKey]);

  const share = useCallback(async () => {
    if (typeof window === 'undefined') return;
    try {
      await navigator.clipboard.writeText(appUrl(block, window.location.origin));
      setShared(true);
      setTimeout(() => setShared(false), 1800);
    } catch {
      /* clipboard may be unavailable */
    }
  }, [block]);

  const copySource = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(source[part]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard may be unavailable */
    }
  }, [part, source]);

  const title = block.title?.trim() || 'Interactive app';
  const provenance = datasetLabel(envelope);
  const loading = envelope.status === 'loading';
  const unavailable = envelope.status === 'unavailable';
  const onScreen = tabVisible && (full || intersecting);

  const fixPrompt = `The interactive app "${title}" hit a runtime error: ${runtimeError ?? ''}. Re-emit a corrected version (one interactive block or one html fence) with the same purpose that works.`;

  const errorBanner = runtimeError ? (
    <div className="flex items-start gap-2 border-b border-rose-400/20 bg-rose-500/5 px-3 py-2 text-[11px] text-rose-200/90">
      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">App error — {runtimeError}</span>
      {onFollowup && (
        <button
          type="button"
          onClick={() => onFollowup(fixPrompt)}
          className="shrink-0 rounded-full border border-rose-300/30 bg-rose-400/10 px-2 py-0.5 text-[10px] font-medium text-rose-100 transition-colors hover:bg-rose-400/20"
        >
          Ask Eclipse to fix
        </button>
      )}
    </div>
  ) : null;

  const stoppedNotice = stopped ? (
    <div
      role="status"
      className="flex items-center gap-2 border-y border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90"
    >
      <AlertTriangle size={13} className="shrink-0" />
      <span className="min-w-0 flex-1">The app navigated away and was stopped.</span>
      <button
        type="button"
        onClick={reload}
        className="shrink-0 rounded-full border border-amber-300/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-100 transition-colors hover:bg-amber-400/20"
      >
        Reload
      </button>
    </div>
  ) : null;

  const marketOverlay = (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/40 backdrop-blur-[1px]">
      <span className="inline-flex items-center gap-2 rounded-full border border-border/50 bg-background/80 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
        Loading market data…
      </span>
    </div>
  );

  const skeleton = (
    <div className="pointer-events-none absolute inset-0 overflow-hidden p-4">
      <div className="flex h-full w-full animate-pulse flex-col gap-3">
        <div className="h-4 w-1/3 rounded-md bg-accent/30" />
        <div className="min-h-0 flex-1 rounded-lg bg-accent/15" />
      </div>
    </div>
  );

  const badges = (
    <>
      {block.provenance === 'illustrative' && (
        <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-300/90">
          Illustrative
        </span>
      )}
      {provenance && (
        <span className="hidden shrink-0 truncate font-mono text-[10px] text-muted-foreground/60 sm:inline" title={provenance}>
          {provenance}
        </span>
      )}
    </>
  );

  const iconButton =
    'inline-flex shrink-0 items-center justify-center gap-1 rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

  // The composed document is already self-contained, so the user can keep it.
  const download = useCallback(() => {
    if (typeof document === 'undefined') return;
    const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    const filename = `${title.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'interactive-app'}.html`;
    if (saveDownloadViaShell(filename, blob)) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, [doc, title]);

  // Full page: a viewport-filling overlay. It remounts the app (a fresh run of
  // the same document) rather than trying to move a live iframe between trees.
  if (full && typeof document !== 'undefined') {
    return createPortal(
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="fixed inset-0 z-[120] flex flex-col bg-background/95 backdrop-blur-xl focus:outline-none"
        role="dialog"
        aria-modal="true"
        aria-label={`${title} (full page)`}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border/40 px-3 py-2 sm:px-4">
          <AppWindow size={14} className="shrink-0 text-primary/80" />
          <h4 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight text-foreground" title={title}>
            {title}
          </h4>
          {badges}
          <button type="button" onClick={reload} title="Reload the app" aria-label="Reload the app" className={iconButton}>
            <RefreshCw size={12} />
            <span className="hidden sm:inline">Reload</span>
          </button>
          <button type="button" onClick={download} title="Download the app as HTML" aria-label="Download the app as HTML" className={iconButton}>
            <Download size={12} />
            <span className="hidden sm:inline">Download</span>
          </button>
          <button type="button" onClick={share} title="Copy a share link" aria-label="Copy a share link" className={iconButton}>
            <Link2 size={12} />
            <span className="hidden sm:inline">{shared ? 'Copied' : 'Share'}</span>
          </button>
          <button type="button" onClick={exitFull} title="Exit full page" aria-label="Exit full page" className={iconButton}>
            <Minimize2 size={12} />
            <span className="hidden sm:inline">Exit</span>
          </button>
        </header>

        {unavailable && (
          <div className="flex shrink-0 items-start gap-2 border-b border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>Data unavailable — {envelope.reason}</span>
          </div>
        )}

        {errorBanner}
        {stoppedNotice}

        <div className="relative min-h-0 flex-1">
          {stopped ? null : (
            <InteractiveFrame
              key={`full-${reloadKey}`}
              srcDoc={doc}
              title={title}
              height="100%"
              nonce={nonce}
              envelope={envelope}
              context={context}
              onScreen={onScreen}
              visible={ready}
              onResize={ignoreResize}
              onReady={onFrameReady}
              onError={setRuntimeError}
              onAsk={onFollowup}
              onOpenLink={openVisualLink}
              onEscape={exitFull}
              onStopped={onFrameStopped}
            />
          )}
          {loading ? marketOverlay : !ready && !stopped ? skeleton : null}
        </div>

        {block.caption && (
          <p className="shrink-0 border-t border-border/30 px-3 py-1.5 text-[10px] text-muted-foreground/60">
            {block.caption}
          </p>
        )}
      </div>,
      document.body,
    );
  }

  return (
    <section
      ref={sectionRef}
      className="group/interactive relative w-full max-w-none"
      aria-label={title}
    >
      {/* Inline output is a bare stage: no card frame, header or footer. The
          illustration itself is the block; controls stay hidden until hover or
          keyboard focus, and only the simulated label is always visible. */}
      <div
        className={cn(
          'pointer-events-none absolute right-1 top-1 z-10 flex items-center gap-0.5 opacity-0 transition-opacity duration-150',
          'focus-within:pointer-events-auto focus-within:opacity-100 group-hover/interactive:pointer-events-auto group-hover/interactive:opacity-100',
          showSource && 'pointer-events-auto opacity-100',
        )}
      >
        <button type="button" onClick={reload} title="Reload the app" aria-label="Reload the app" className={iconButton}>
          <RefreshCw size={12} />
        </button>
        <button
          type="button"
          onClick={() => setShowSource((value) => !value)}
          title={showSource ? 'Hide editor' : 'Edit source'}
          aria-label={showSource ? 'Hide editor' : 'Edit source'}
          aria-pressed={showSource}
          className={iconButton}
        >
          <Code size={12} />
        </button>
        <button type="button" onClick={download} title="Download the app as HTML" aria-label="Download the app as HTML" className={iconButton}>
          <Download size={12} />
        </button>
        <button type="button" onClick={share} title="Copy a share link" aria-label="Copy a share link" className={iconButton}>
          {shared ? <Check size={12} /> : <Link2 size={12} />}
        </button>
        <button
          type="button"
          onClick={() => setFull(true)}
          title="Open full page"
          aria-label="Open full page"
          className={iconButton}
        >
          <Maximize2 size={12} />
        </button>
      </div>

      {unavailable && (
        <div className="flex items-start gap-2 border-b border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>Data unavailable — {envelope.reason}</span>
        </div>
      )}

      {errorBanner}
      {stoppedNotice}

      <div className="relative w-full" style={stopped ? undefined : { height }}>
        {stopped ? null : (
          <InteractiveFrame
            key={reloadKey}
            srcDoc={doc}
            title={title}
            height={height}
            nonce={nonce}
            envelope={envelope}
            context={context}
            onScreen={onScreen}
            visible={ready}
            onResize={onResize}
            onReady={onFrameReady}
            onError={setRuntimeError}
            onAsk={onFollowup}
            onOpenLink={openVisualLink}
            onStopped={onFrameStopped}
          />
        )}
        {loading ? marketOverlay : !ready && !stopped ? skeleton : null}
      </div>

      {block.provenance === 'illustrative' && (
        <span className="pointer-events-none absolute bottom-1 right-2 z-10 text-[9px] font-medium uppercase tracking-wide text-muted-foreground/50">
          Illustrative
        </span>
      )}

      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize app (drag, arrow keys; double-click to reset)"
        tabIndex={0}
        onPointerDown={beginResize}
        onKeyDown={onHandleKey}
        onDoubleClick={resetHeight}
        className="group/resize flex h-2 w-full cursor-ns-resize touch-none items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <span className="h-0.5 w-8 rounded-full bg-transparent transition-colors group-hover/resize:bg-border/60 group-focus-visible/resize:bg-border/60" />
      </div>

      {showSource && (
        <div className="border-t border-border/20">
          <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5">
            <div className="flex items-center rounded-lg bg-white/[0.04] p-0.5">
              {INTERACTIVE_SOURCE_PARTS.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setPart(name)}
                  aria-pressed={part === name}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide transition-colors',
                    part === name ? 'bg-white/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {name}
                </button>
              ))}
            </div>
            {edited && (
              <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] text-primary/90">
                Edited locally
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={applySource}
                disabled={!dirty}
                title="Apply and run (Ctrl/Cmd+Enter)"
                aria-label="Apply and run"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/40 bg-primary/15 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/25 disabled:opacity-40"
              >
                <Play size={12} />
                <span>Apply</span>
              </button>
              <button
                type="button"
                onClick={resetSource}
                disabled={!edited && sameSource(source, original)}
                title="Restore the model's version"
                aria-label="Restore the model's version"
                className={cn(iconButton, 'disabled:opacity-40')}
              >
                <RotateCcw size={12} />
              </button>
              <button type="button" onClick={copySource} className={iconButton} aria-label={`Copy ${part}`}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          <div className="px-2 pb-2">
            <InteractiveSourceEditor
              part={part}
              value={source[part]}
              onChange={(next) => setSource((current) => ({ ...current, [part]: next }))}
              onRun={applySource}
            />
          </div>
          <p className="border-t border-border/20 px-3 py-1.5 text-[10px] text-muted-foreground/60">
            Applied code runs in the same sandbox (offline, opaque origin). Edits stay on this device and never
            rewrite the saved file.
          </p>
        </div>
      )}
    </section>
  );
}
