// ─── PDF viewer model (W12) ──────────────────────────────────────────────────
//
// Pure page/zoom/quote arithmetic for the real PDF viewer. The component owns
// fetching and rendering; everything that can be wrong in an off-by-one or a
// zoom clamp lives here so it is unit-testable without a DOM or a PDF.
//
// The viewer is deliberately raster + text-layer: the runtime renders ONE page
// on demand and returns the page's text lines with normalized boxes, so a
// 200-page file never loads 200 pages and selection works on real DOM text.

import { boundQuote } from '@/lib/chat/quote';
import type { MessageQuote } from '@/types/chat';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3;
export const ZOOM_STEP = 0.25;
/** Extra pages fetched around the current page (1 = current ± 1). */
export const PAGE_WINDOW_RADIUS = 1;

export interface PdfPageMeta {
  index: number;
  /** Page width in PDF points. */
  width: number;
  /** Page height in PDF points. */
  height: number;
}

export interface PdfMeta {
  pageCount: number;
  pages: PdfPageMeta[];
  renderer: string;
  textLayer: boolean;
}

export interface PdfLine {
  text: string;
  /** Normalized 0..1 left/top/width/height, top-left origin. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfPageText {
  page: number;
  width: number;
  height: number;
  hasTextLayer: boolean;
  lines: PdfLine[];
}

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page) || pageCount <= 0) return 0;
  return Math.min(Math.max(0, Math.trunc(page)), pageCount - 1);
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  const stepped = Math.round(zoom / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(stepped.toFixed(2))));
}

export function nextPage(page: number, pageCount: number): number {
  return clampPage(page + 1, pageCount);
}

export function prevPage(page: number, pageCount: number): number {
  return clampPage(page - 1, pageCount);
}

/** The pages worth fetching for `page`: current plus a small clamped window. */
export function pageWindow(
  page: number,
  pageCount: number,
  radius = PAGE_WINDOW_RADIUS,
): number[] {
  const current = clampPage(page, pageCount);
  const pages: number[] = [];
  for (let offset = -radius; offset <= radius; offset += 1) {
    const candidate = current + offset;
    if (candidate >= 0 && candidate < pageCount) pages.push(candidate);
  }
  return pages;
}

/**
 * Raster scale for a zoom level. The backend caps its own scale; this keeps the
 * request bounded and gives a crisp page at 200% without asking for 8000px.
 */
export function rasterScale(zoom: number): number {
  return Math.min(3, Math.max(1, clampZoom(zoom) * 1.4));
}

/** CSS percentages for one text line over the rendered page. */
export function lineStyle(line: PdfLine): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  const pct = (value: number) => `${Math.min(100, Math.max(0, value * 100)).toFixed(3)}%`;
  return {
    left: pct(line.x),
    top: pct(line.y),
    width: pct(line.w),
    height: pct(line.h),
  };
}

/** A short page label: `3 / 200`. */
export function pageLabel(page: number, pageCount: number): string {
  return `${clampPage(page, pageCount) + 1} / ${Math.max(1, pageCount)}`;
}

/**
 * Build a bounded chat quote from a PDF selection. The page number travels in
 * `source`, which the quote card shows and the harness preamble names, so the
 * model knows which page a passage came from.
 */
export function quoteFromPdfSelection(
  raw: string,
  options: { artifactId: string; name: string; page: number },
): MessageQuote | null {
  const bounded = boundQuote(raw);
  if (!bounded.text) return null;
  const page = Math.max(1, Math.trunc(options.page));
  return {
    text: bounded.text,
    messageId: `artifact:${options.artifactId}`,
    role: 'assistant',
    author: options.name,
    source: `${options.name} · p. ${page}`,
    ...(bounded.truncated ? { truncated: true } : {}),
  };
}
