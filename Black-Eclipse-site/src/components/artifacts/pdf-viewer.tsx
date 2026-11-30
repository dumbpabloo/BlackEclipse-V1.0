'use client';

// ─── Real PDF viewer (W12) ───────────────────────────────────────────────────
//
// The Artifact Center used to show a PDF in a fixed 320px iframe: no page
// navigation, no zoom, no selectable text. This viewer loads ONE page at a time
// from the runtime (raster + a positioned text layer), so a 200-page file opens
// on page 1 immediately and page 150 is fetched only when asked for.
//
// `/pdf/pages/{n}` returns a PNG; `/pdf/pages/{n}/text` returns the page's text
// lines with normalized boxes. The text lines are real DOM spans over the image,
// so native selection (and copy) works; the selection becomes a chat quote that
// carries the page number.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  MessageSquareText,
  ZoomIn,
  ZoomOut,
} from '@/lib/icons';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  clampPage,
  clampZoom,
  lineStyle,
  nextPage,
  pageLabel,
  pageWindow,
  prevPage,
  quoteFromPdfSelection,
  rasterScale,
  type PdfLine,
  type PdfMeta,
  type PdfPageText,
} from '@/lib/artifacts/pdf-viewer';
import {
  getPdfMeta,
  getPdfPageText,
  pdfPageUrl,
} from '@/lib/harness/clients/artifacts-browser';
import type { MessageQuote } from '@/types/chat';

export interface PdfViewerShellProps {
  artifactId: string;
  name: string;
  meta: PdfMeta | null;
  page: number;
  zoom: number;
  text: PdfPageText | null;
  loading: boolean;
  error: string | null;
  selection: string;
  onPage: (page: number) => void;
  onZoom: (zoom: number) => void;
  onQuote: () => void;
  onSelection: (text: string) => void;
  className?: string;
}

const MAX_RAIL = 12;

function railPages(page: number, pageCount: number): number[] {
  if (pageCount <= MAX_RAIL) return Array.from({ length: pageCount }, (_, i) => i);
  const start = Math.max(0, Math.min(pageCount - MAX_RAIL, page - Math.floor(MAX_RAIL / 2)));
  return Array.from({ length: MAX_RAIL }, (_, i) => start + i);
}

/** Presentational viewer: no fetching, so it is SSR-testable. */
export function PdfViewerShell({
  artifactId,
  name,
  meta,
  page,
  zoom,
  text,
  loading,
  error,
  selection,
  onPage,
  onZoom,
  onQuote,
  onSelection,
  className,
}: PdfViewerShellProps) {
  const t = useT();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageCount = meta?.pageCount ?? 0;
  const current = clampPage(page, pageCount);
  const size = meta?.pages?.[current];
  const aspect = size && size.width > 0 ? size.height / size.width : 1.294;

  return (
    <div
      className={cn('flex flex-col overflow-hidden rounded-lg glass-card-subtle', className)}
      role="group"
      aria-label={t('artifacts.pdf.viewer', { name })}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border/20 px-2 py-1.5">
        <button
          type="button"
          onClick={() => onPage(prevPage(current, pageCount))}
          disabled={current <= 0}
          aria-label={t('artifacts.pdf.previous')}
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-30"
        >
          <ChevronLeft size={14} />
        </button>
        <input
          type="number"
          min={1}
          max={Math.max(1, pageCount)}
          value={pageCount ? current + 1 : 1}
          onChange={(event) => onPage(clampPage(Number(event.target.value) - 1, pageCount))}
          aria-label={t('artifacts.pdf.page')}
          className="w-12 rounded-md border border-border/30 bg-transparent px-1 py-0.5 text-center text-[11px] tabular-nums outline-none focus:border-primary/50"
        />
        <span className="text-[11px] tabular-nums text-muted-foreground/70">
          {pageLabel(current, pageCount)}
        </span>
        <button
          type="button"
          onClick={() => onPage(nextPage(current, pageCount))}
          disabled={current >= pageCount - 1}
          aria-label={t('artifacts.pdf.next')}
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-30"
        >
          <ChevronRight size={14} />
        </button>
        <span className="mx-1 h-4 w-px bg-border/30" aria-hidden />
        <button
          type="button"
          onClick={() => onZoom(clampZoom(zoom - 0.25))}
          aria-label={t('artifacts.pdf.zoomOut')}
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground"
        >
          <ZoomOut size={14} />
        </button>
        <span className="w-10 text-center text-[11px] tabular-nums text-muted-foreground/70">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => onZoom(clampZoom(zoom + 0.25))}
          aria-label={t('artifacts.pdf.zoomIn')}
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground"
        >
          <ZoomIn size={14} />
        </button>
        {meta && !meta.textLayer && (
          <span className="ml-auto text-[10px] text-amber-300/80">
            {t('artifacts.pdf.noTextLayer')}
          </span>
        )}
      </div>

      {pageCount > MAX_RAIL && (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border/10 px-2 py-1">
          {railPages(current, pageCount).map((index) => (
            <button
              key={index}
              type="button"
              onClick={() => onPage(index)}
              aria-current={index === current ? 'page' : undefined}
              className={cn(
                'min-w-6 rounded px-1 py-0.5 text-[10px] tabular-nums',
                index === current
                  ? 'bg-primary/20 text-foreground'
                  : 'text-muted-foreground/70 hover:bg-white/5 hover:text-foreground',
              )}
            >
              {index + 1}
            </button>
          ))}
        </div>
      )}

      <div ref={stageRef} className="min-h-0 flex-1 overflow-auto bg-black/20 p-3">
        {error ? (
          <div className="flex h-full min-h-40 items-center justify-center px-3 text-center text-[12px] text-rose-300/90" role="alert">
            {error}
          </div>
        ) : !meta ? (
          <div className="flex h-full min-h-40 items-center justify-center gap-2 text-[12px] text-muted-foreground/60">
            <Loader2 size={13} className="animate-spin" /> {t('common.loading')}
          </div>
        ) : (
          <div
            className="relative mx-auto bg-white shadow-sm"
            style={{ width: `${Math.round(zoom * 100)}%`, aspectRatio: `1 / ${aspect}` }}
          >
            <img
              key={`${current}-${rasterScale(zoom)}`}
              src={pdfPageUrl(artifactId, current, rasterScale(zoom))}
              alt=""
              className="absolute inset-0 h-full w-full select-none"
              draggable={false}
            />
            <div
              className="absolute inset-0 select-text"
              onMouseUp={() => {
                const selected = typeof window === 'undefined' ? '' : window.getSelection()?.toString() ?? '';
                onSelection(selected);
              }}
              data-pdf-text-layer={current}
            >
              {(text?.lines ?? []).map((line: PdfLine, index: number) => (
                <span
                  key={index}
                  className="absolute whitespace-pre text-transparent"
                  style={{ ...lineStyle(line), fontSize: '0.5rem', lineHeight: 1 }}
                >
                  {line.text}
                </span>
              ))}
            </div>
            {loading && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/10">
                <Loader2 size={16} className="animate-spin text-muted-foreground/70" />
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex min-h-9 items-center gap-2 border-t border-border/20 px-2 py-1.5">
        <span className="truncate text-[10px] text-muted-foreground/60">{name}</span>
        {selection.trim() && (
          <button
            type="button"
            onClick={onQuote}
            className="ml-auto inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-1 text-[11px] text-foreground hover:bg-primary/25"
          >
            <MessageSquareText size={12} /> {t('artifacts.pdf.quote')}
          </button>
        )}
      </div>
    </div>
  );
}

export interface PdfViewerProps {
  artifactId: string;
  name: string;
  initialPage?: number;
  onQuote?: (quote: MessageQuote) => void;
  /** The 1-based page currently shown, so a comment can default to it. */
  onPageChange?: (page: number) => void;
  className?: string;
}

/** Container: fetches metadata and only the pages in the current window. */
export function PdfViewer({ artifactId, name, initialPage = 0, onQuote, onPageChange, className }: PdfViewerProps) {
  const [meta, setMeta] = useState<PdfMeta | null>(null);
  const [page, setPage] = useState(initialPage);
  const [zoom, setZoom] = useState(1);
  const [texts, setTexts] = useState<Record<number, PdfPageText>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState('');
  useEffect(() => {
    onPageChange?.(page + 1);
  }, [onPageChange, page]);
  const requested = useRef(new Set<number>());

  useEffect(() => {
    let alive = true;
    setMeta(null);
    setError(null);
    getPdfMeta(artifactId)
      .then((next) => {
        if (!alive) return;
        setMeta(next);
        setPage((current) => clampPage(current, next.pageCount));
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [artifactId]);

  useEffect(() => {
    if (!meta) return;
    let alive = true;
    const pages = pageWindow(page, meta.pageCount).filter((index) => !requested.current.has(index));
    if (pages.length === 0) return;
    pages.forEach((index) => requested.current.add(index));
    setLoading(true);
    Promise.all(
      pages.map((index) =>
        getPdfPageText(artifactId, index)
          .then((result) => [index, result] as const)
          .catch(() => null),
      ),
    )
      .then((results) => {
        if (!alive) return;
        setTexts((current) => {
          const next = { ...current };
          for (const entry of results) {
            if (entry) next[entry[0]] = entry[1];
          }
          return next;
        });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [artifactId, meta, page]);

  const handleQuote = useCallback(() => {
    if (!meta) return;
    const quote = quoteFromPdfSelection(selection, {
      artifactId,
      name,
      page: page + 1,
    });
    if (!quote) return;
    onQuote?.(quote);
    setSelection('');
    if (typeof window !== 'undefined') window.getSelection()?.removeAllRanges();
  }, [artifactId, meta, name, onQuote, page, selection]);

  return (
    <PdfViewerShell
      artifactId={artifactId}
      name={name}
      meta={meta}
      page={page}
      zoom={zoom}
      text={meta ? texts[page] ?? null : null}
      loading={loading}
      error={error}
      selection={selection}
      onPage={(next) => {
        setSelection('');
        setPage((current) => (next === current ? current : next));
      }}
      onZoom={(next) => setZoom(clampZoom(next))}
      onQuote={handleQuote}
      onSelection={setSelection}
      className={className}
    />
  );
}
