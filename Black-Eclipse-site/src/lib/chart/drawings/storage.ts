// ── Per-symbol drawing persistence ───────────────────────────────────────────
// One localStorage document, keyed by symbol. Shared by the ECharts chart and
// the canvas engine so a level drawn on one surface is visible on the other.

import type { ChartDrawing } from '@/lib/chart/types';

export const DRAWINGS_KEY = 'be_chart_drawings';

type DrawingBook = Record<string, ChartDrawing[]>;

function readBook(): DrawingBook {
  try {
    const raw = localStorage.getItem(DRAWINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as DrawingBook) : {};
  } catch {
    return {};
  }
}

export function loadSavedDrawings(symbol: string): ChartDrawing[] {
  const book = readBook();
  const drawings = book[symbol.toUpperCase()];
  return Array.isArray(drawings) ? drawings : [];
}

export function saveDrawings(symbol: string, drawings: ChartDrawing[]): void {
  try {
    const book = readBook();
    book[symbol.toUpperCase()] = drawings;
    localStorage.setItem(DRAWINGS_KEY, JSON.stringify(book));
  } catch {
    /* quota/private mode — best effort */
  }
}
