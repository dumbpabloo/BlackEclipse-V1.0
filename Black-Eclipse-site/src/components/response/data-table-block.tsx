'use client';

// ── DataTableBlock — interactive table block ──────────────────────────────────
// Fully local interactions (no model calls): column sort, a text filter across
// all cells, and pagination. Copy serialises the *filtered + sorted* view to TSV.
// Visual skin: Concept A (`src/app/tables.css`) — flat dark frame, glass-blur
// header, transparent body cells, left-aligned sans data.

import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Search,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { inlineText, isNumericText, isUnavailableText, parseInline } from '@/lib/chat/markdown';
import { renderInline } from '@/components/chat/markdown';
import {
  formatNumericCell,
  numericCellValue,
} from '@/lib/response/table-presentation';
import type { TableCell } from '@/lib/response/contract';

export interface DataTableBlockProps {
  title?: string;
  caption?: string;
  source?: string;
  asOf?: string;
  columns: { key: string; label: string; align?: 'left' | 'center' | 'right'; hint?: string }[];
  rows: Record<string, TableCell>[];
  filterable?: boolean;
  sortable?: boolean;
  pageSize?: number;
  compact?: boolean;
}

type SortState = { key: string; dir: 'asc' | 'desc' } | null;
type TableAlign = 'left' | 'center' | 'right';

function cellText(cell: TableCell): string {
  if (cell == null) return '';
  if (typeof cell === 'boolean') return cell ? 'yes' : 'no';
  if (typeof cell === 'number') return formatNumericCell(cell) ?? String(cell);
  return String(cell);
}

/** A cell's plain text with inline Markdown markers removed (for filter/sort/TSV). */
function plainText(cell: TableCell): string {
  return inlineText(parseInline(cellText(cell)));
}

function numericValue(cell: TableCell): number | null {
  if (cell == null) return null;
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  if (typeof cell === 'string' && isNumericText(inlineText(parseInline(cell)))) return numericCellValue(cell);
  return null;
}

function renderCell(cell: TableCell) {
  const text = cellText(cell);
  if (cell == null || (typeof cell === 'string' && isUnavailableText(text))) {
    return <span className="be-unavailable">{cell == null ? 'UNAVAILABLE' : text}</span>;
  }
  // Cells may carry inline Markdown (the deterministic planner lifts GFM table
  // cells verbatim), so render it as real elements — **bold** must be bold.
  return renderInline(parseInline(text));
}

export function DataTableBlock({
  title,
  caption,
  source,
  asOf,
  columns,
  rows,
  filterable = true,
  sortable = true,
  pageSize = 25,
  compact = false,
}: DataTableBlockProps) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SortState>(null);
  const [page, setPage] = useState(0);
  const [copied, setCopied] = useState(false);

  // Concept A: every column reads left-to-right by default; only an explicit
  // contract alignment (for example a planner-requested right-aligned financial
  // column) moves a header and its values. No data-inferred numeric right-align.
  const alignments = useMemo<Record<string, TableAlign>>(
    () => Object.fromEntries(columns.map((col) => [col.key, col.align ?? 'left'])),
    [columns],
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    let out = rows;
    if (q) {
      out = rows.filter((row) => columns.some((col) => plainText(row[col.key]).toLowerCase().includes(q)));
    }
    if (sort) {
      const { key, dir } = sort;
      const numeric = out.every((row) => numericCellValue(row[key]) != null || row[key] == null);
      out = [...out].sort((a, b) => {
        if (numeric) {
          const av = numericCellValue(a[key]) ?? -Infinity;
          const bv = numericCellValue(b[key]) ?? -Infinity;
          return dir === 'asc' ? av - bv : bv - av;
        }
        const av = plainText(a[key]).toLowerCase();
        const bv = plainText(b[key]).toLowerCase();
        return dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    return out;
  }, [rows, columns, filter, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(safePage * pageSize, safePage * pageSize + pageSize);

  const toggleSort = (key: string) => {
    if (!sortable) return;
    setSort((s) => (s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));
  };

  const copyTsv = async () => {
    const header = columns.map((c) => inlineText(parseInline(c.label))).join('\t');
    const body = filtered.map((row) => columns.map((c) => plainText(row[c.key])).join('\t')).join('\n');
    try {
      await navigator.clipboard.writeText([header, body].join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const showTools = (filterable || sortable) && rows.length > 3;

  return (
    <div className="w-full">
      {(title || source || asOf) && (
        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
          {title && <h4 className="text-sm font-semibold text-foreground">{title}</h4>}
          {(source || asOf) && (
            <span className="font-mono text-[10px] text-muted-foreground/60">
              {source}
              {source && asOf ? ' · ' : ''}
              {asOf}
            </span>
          )}
        </div>
      )}

      {showTools && (
        <div className="be-table-toolbar">
          {filterable && (
            <label className="be-table-filter">
              <Search size={12} aria-hidden="true" />
              <input
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                }}
                placeholder="Filter rows…"
                aria-label="Filter table rows"
                className="be-table-filter-input"
              />
            </label>
          )}
          <span className="be-table-toolbar-spacer" />
          <button
            type="button"
            onClick={() => void copyTsv()}
            className={cn('be-table-tool', copied && 'is-copied')}
            title="Copy table as TSV"
          >
            {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy TSV'}
          </button>
        </div>
      )}

      <div className="be-table-frame w-full">
        <div
          className="be-table-scroll"
          role="region"
          aria-label={title ? `${title} table` : 'Data table'}
          tabIndex={0}
        >
          <table className={cn('be-table w-full min-w-[560px] text-left', compact && 'be-table--compact')}>
            <thead>
              <tr>
                {columns.map((col) => {
                  const active = sort?.key === col.key;
                  const align = alignments[col.key];
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      title={col.hint}
                      style={align === 'left' ? undefined : { textAlign: align }}
                      aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : sortable ? 'none' : undefined}
                    >
                      {sortable ? (
                        <button
                          type="button"
                          className={cn(
                            'be-th-sort',
                            align === 'right' && 'be-th-sort--right',
                            align === 'center' && 'be-th-sort--center',
                          )}
                          onClick={() => toggleSort(col.key)}
                        >
                          <span>{renderInline(parseInline(col.label))}</span>
                          <span className="be-sort-ico" aria-hidden="true">
                            {active ? (
                              sort!.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />
                            ) : (
                              <ArrowUpDown size={11} />
                            )}
                          </span>
                        </button>
                      ) : (
                        renderInline(parseInline(col.label))
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, ri) => (
                <tr key={ri}>
                  {columns.map((col) => {
                    const cell = row[col.key] ?? null;
                    const numeric = numericValue(cell) != null;
                    const align = alignments[col.key];
                    return (
                      <td
                        key={col.key}
                        className={cn(numeric && 'be-figure')}
                        style={align === 'left' ? undefined : { textAlign: align }}
                      >
                        {renderCell(cell)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={columns.length} className="be-empty-cell">
                    {filtered.length === 0 ? 'No matching rows.' : 'No rows.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="be-table-foot">
        <div className="be-table-meta">
          {caption && <span>{caption}</span>}
          {caption && <span aria-hidden="true">·</span>}
          <span>
            {filtered.length} row{filtered.length === 1 ? '' : 's'}
          </span>
        </div>
        {pageCount > 1 && (
          <div className="be-pager">
            <button
              type="button"
              className="be-pager-btn"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              aria-label="Previous page"
            >
              <ChevronLeft size={10} aria-hidden="true" />
              Prev
            </button>
            <span className="be-pager-count" aria-live="polite">
              {safePage + 1} / {pageCount}
            </span>
            <button
              type="button"
              className="be-pager-btn"
              onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              disabled={safePage >= pageCount - 1}
              aria-label="Next page"
            >
              Next
              <ChevronRight size={10} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default DataTableBlock;
