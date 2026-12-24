'use client';

// ─── Canvas dock — the right-hand reading surface ────────────────────────────
// A real sibling column in the shell row (NOT an overlay), so the header and the
// active tab shrink to make room. Viewer-first: it renders chat content
// (markdown / code / report / url / image) at reading width; when the view is
// backed by a canvas artifact it hosts the editable CanvasScreen instead.

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from '@/lib/compat/next-dynamic';
import { FileJson, FileText, Loader2, SquareCode, SquarePen, X } from '@/lib/icons';
import type { CanvasContent, CanvasContentKind } from '@/lib/canvas/content';
import { makeCanvasEditable } from '@/lib/canvas/save-to-edit';
import { useCommandStore } from '@/lib/search/store';
import {
  DOCK_TAB_SPECS,
  loadDockTab,
  moveDockTab,
  saveDockTab,
  tabIndex as dockTabIndex,
  type DockTab,
} from '@/lib/canvas/dock-tabs';
import { CanvasViewer } from './canvas-viewer';
import { ReportArtifactView } from './report-artifact-view';
import { FilesPanel, RunsPanel, StatusPanel } from './dock-panels';
import { BrowserPanel } from './browser-panel';

const CanvasScreen = dynamic(
  () => import('./canvas-screen').then((m) => m.CanvasScreen),
  { ssr: false },
);

const WIDTH_KEY = 'be_canvas_dock_width';
const MIN_WIDTH = 340;
const MAX_WIDTH = 920;

function loadWidth(): number {
  if (typeof window === 'undefined') return 520;
  const raw = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH ? raw : 520;
}

function KindIcon({ kind }: { kind: CanvasContentKind }) {
  if (kind === 'code') return <SquareCode className="h-5 w-5" />;
  if (kind === 'report') return <FileJson className="h-5 w-5" />;
  // A prose answer opened in Canvas is a WRITING surface — the icon reads as a
  // pen, not a generic file.
  if (kind === 'markdown') return <SquarePen className="h-5 w-5" />;
  return <FileText className="h-5 w-5" />;
}

const SURFACE_LABEL: Record<CanvasContentKind, string> = {
  markdown: 'Writing',
  code: 'Code',
  report: 'Report',
  url: 'Web page',
  image: 'Image',
};

/** The dock header: one rounded surface card (public for a pure render test). */
export function CanvasHeaderCard({
  content,
  saving = false,
  onSaveToEdit,
  onClose,
}: {
  content: CanvasContent | null;
  saving?: boolean;
  onSaveToEdit?: () => void;
  onClose: () => void;
}) {
  return (
    <header className="shrink-0 p-2.5 pb-0">
      <div
        className="flex items-center gap-3 rounded-2xl border border-border/40 bg-card px-3 py-2.5 dark:bg-[#141414]"
        title={content?.title ?? 'Canvas'}
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-black/40 text-primary ring-1 ring-inset ring-white/[0.06] dark:bg-[#0b0b0c]">
          {content ? <KindIcon kind={content.kind} /> : <SquarePen className="h-5 w-5" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight text-foreground">
          {content ? SURFACE_LABEL[content.kind] : 'Canvas'}
        </span>
        {content && !content.editable && onSaveToEdit ? (
          <button
            type="button"
            onClick={onSaveToEdit}
            disabled={saving}
            className="shrink-0 rounded-full border border-border/40 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Save this view as an editable canvas artifact"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Save to edit'}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Canvas"
          title="Close Canvas"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
}

export function CanvasDock() {
  const content = useCommandStore((s) => s.canvasView);
  const reportView = useCommandStore((s) => s.reportView);
  const artifactId = useCommandStore((s) => s.pendingCanvasArtifactId);
  const close = useCommandStore((s) => s.closeCanvas);

  const [width, setWidth] = useState(loadWidth);
  const [tab, setTab] = useState<DockTab>(() => loadDockTab(typeof window === 'undefined' ? null : window.localStorage));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dragging = useRef(false);

  useEffect(() => {
    if (typeof window !== 'undefined') saveDockTab(window.localStorage, tab);
  }, [tab]);

  // A response opened in Canvas is a reason to look at the Canvas surface.
  useEffect(() => {
    if (content) setTab('canvas');
  }, [content]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (!dragging.current) return;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - event.clientX));
      setWidth(next);
    };
    const onUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      try { localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* ignore quota */ }
      document.body.style.cursor = '';
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [width]);

  const openFollowup = useCallback((prompt: string) => {
    useCommandStore.getState().dispatch({ tab: 'chat', params: { prompt } });
  }, []);

  // Turn ephemeral response content into a real, editable canvas artifact.
  const saveToEdit = useCallback(async () => {
    if (!content || content.editable) return;
    setSaving(true);
    setSaveError(null);
    try {
      await makeCanvasEditable();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save this to Canvas');
    } finally {
      setSaving(false);
    }
  }, [content]);

  // Artifact-backed: the editor owns its own card + header.
  if (artifactId) {
    return (
      <div
        className="fixed inset-0 z-[150] flex h-full w-full flex-col bg-background md:static md:z-auto md:w-auto md:shrink-0"
        style={typeof window !== 'undefined' && window.innerWidth >= 768 ? { width } : undefined}
      >
        <CanvasScreen inline initialArtifactId={artifactId} onClose={close} />
      </div>
    );
  }

  return (
    <aside
      className="fixed inset-0 z-[150] flex h-full w-full flex-col bg-background md:static md:z-auto md:h-full md:w-auto"
      style={typeof window !== 'undefined' && window.innerWidth >= 768 ? { width } : undefined}
      aria-label="Eclipse Canvas"
    >
      {/* Drag handle — lets the user resize the reading surface. */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={() => { dragging.current = true; document.body.style.cursor = 'col-resize'; }}
        className="absolute inset-y-0 left-0 z-10 hidden w-1.5 -translate-x-1/2 cursor-col-resize bg-transparent transition-colors hover:bg-primary/30 md:block"
      />
      <section className="glass-card flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl">
        {reportView ? (
          <>
            <CanvasHeaderCard
              content={{ id: `report-${reportView.artifactId}`, kind: 'report', title: reportView.title, editable: false }}
              onClose={close}
            />
            <div className="min-h-0 flex-1 overflow-hidden p-3">
              <ReportArtifactView artifactId={reportView.artifactId} fallbackName={reportView.title} />
            </div>
          </>
        ) : (
        <>
        <CanvasHeaderCard
          content={content}
          saving={saving}
          onSaveToEdit={() => void saveToEdit()}
          onClose={close}
        />

        <nav
          role="tablist"
          aria-label="Dock surfaces"
          className="flex shrink-0 items-center gap-1 px-3 pb-1 pt-2"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            event.preventDefault();
            const next = moveDockTab(tab, event.key === 'ArrowRight' ? 1 : -1);
            setTab(next);
            const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            buttons[dockTabIndex(next)]?.focus();
          }}
        >
          {DOCK_TAB_SPECS.map((spec) => (
            <button
              key={spec.id}
              type="button"
              role="tab"
              id={`dock-tab-${spec.id}`}
              aria-selected={tab === spec.id}
              aria-controls={`dock-panel-${spec.id}`}
              tabIndex={tab === spec.id ? 0 : -1}
              onClick={() => setTab(spec.id)}
              title={spec.hint}
              className={
                tab === spec.id
                  ? 'rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary'
                  : 'rounded-full px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground'
              }
            >
              {spec.label}
            </button>
          ))}
        </nav>

        <div
          role="tabpanel"
          id={`dock-panel-${tab}`}
          aria-labelledby={`dock-tab-${tab}`}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {tab === 'canvas' ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {saveError ? <p className="mb-3 text-xs text-rose-300">{saveError}</p> : null}
              {content ? (
                <CanvasViewer content={content} onFollowup={openFollowup} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <SquarePen className="h-7 w-7 text-muted-foreground/50" />
                  <p className="text-sm font-medium text-foreground">Nothing open in Canvas</p>
                  <p className="max-w-[38ch] text-xs text-muted-foreground/70">
                    Use <span className="text-foreground/80">Open in Canvas</span> on a chat response to read
                    it here at full width.
                  </p>
                </div>
              )}
            </div>
          ) : tab === 'files' ? (
            <FilesPanel />
          ) : tab === 'runs' ? (
            <RunsPanel />
          ) : tab === 'browser' ? (
            <BrowserPanel />
          ) : (
            <StatusPanel />
          )}
        </div>
        </>
        )}
      </section>
    </aside>
  );
}
