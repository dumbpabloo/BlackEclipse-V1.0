// ── Table presentation ────────────────────────────────────────────────────────
//
// Financial tables read left-to-right, so numbers belong on the right and text
// on the left. The contract lets the planner choose an alignment; when it does
// not, this module infers it from the DATA (never from the column label alone)
// and formats raw numbers with locale separators. Numeric strings are left
// exactly as written: they may carry a currency, a percent sign or a magnitude
// suffix that formatting must not guess at.

import { inlineText, isNegativeValue, isNumericText, isUnavailableText, parseInline } from '@/lib/chat/markdown';
import type { TableCell } from './contract';

export type TableAlign = 'left' | 'center' | 'right';

function textOf(cell: TableCell): string {
  if (cell == null) return '';
  if (typeof cell === 'boolean') return cell ? 'yes' : 'no';
  return String(cell);
}

/** The numeric value of a cell, accepting formatted financial strings. */
export function numericCellValue(cell: TableCell): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  if (typeof cell !== 'string') return null;
  const plain = inlineText(parseInline(cell));
  if (!isNumericText(plain)) return null;
  const n = Number(plain.replace(/[()$€£¥,%KMBT\s]/gi, ''));
  if (!Number.isFinite(n)) return null;
  return isNegativeValue(plain) ? -Math.abs(n) : n;
}

/** Locale-format a raw numeric cell; strings keep their supplied formatting. */
export function formatNumericCell(cell: TableCell): string | null {
  if (typeof cell !== 'number' || !Number.isFinite(cell)) return null;
  return cell.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

/**
 * The alignment for one column: an explicit choice wins; otherwise a column
 * whose meaningful cells are mostly numeric right-aligns.
 *
 * "Meaningful" matters. Unavailable markers (`—`, `N/A`, `UNAVAILABLE`, …) are
 * *missing data*, not prose, so they are excluded from the vote — otherwise a
 * couple of empty cells could flip an otherwise numeric column to the left.
 * The old rule required 80% numeric, which made the same column change sides as
 * soon as a few `N/A` rows appeared (or a positive `+1.2%` cell failed to parse).
 */
export function resolveColumnAlign(
  column: { align?: TableAlign },
  rows: ReadonlyArray<Record<string, TableCell>>,
  key: string,
): TableAlign {
  if (column.align) return column.align;
  const cells = rows.map((row) => textOf(row[key] ?? null));
  return resolveColumnAlignFromCells(cells);
}

/**
 * Array form of {@link resolveColumnAlign}, shared by the plain-Markdown table
 * renderer (which works on cell text, not records). Explicit alignment wins;
 * otherwise right when numeric cells are at least half of the meaningful cells.
 */
export function resolveColumnAlignFromCells(
  cells: ReadonlyArray<string | null>,
  explicit?: TableAlign,
): TableAlign {
  if (explicit) return explicit;
  let numeric = 0;
  let text = 0;
  for (const cell of cells) {
    const t = (cell ?? '').trim();
    if (!t || isUnavailableText(t)) continue; // blank + unavailable do not vote
    if (isNumericText(t)) numeric += 1;
    else text += 1;
  }
  return numeric > 0 && numeric >= text ? 'right' : 'left';
}

/** True when a label names a P&L/loss column (used for compact tone hints). */
export function isLossColumn(label: string): boolean {
  return /\b(loss|drawdown|p&l|pnl)\b/i.test(label);
}
