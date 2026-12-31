'use client';

// Shared frosted-glass viewers for spreadsheets (.xlsx/.xlsm/.csv/.tsv/.parquet),
// Word documents (.docx), and PowerPoint decks (.pptx).

import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type {
  OfficeDocPreview,
  OfficeSlidesPreview,
  SpreadsheetPreview,
} from '@/lib/files/tabular';

function isNumericCell(value: string | number | boolean): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return /^[+-]?[$€£¥]?[\d,]+(\.\d+)?%?$/.test(trimmed);
}

export function SpreadsheetViewer({
  data,
  onSheetChange,
  onPageChange,
  rawToggle,
  className,
}: {
  data: SpreadsheetPreview;
  onSheetChange?: (sheet: string) => void;
  onPageChange?: (nextOffset: number) => void;
  /** Optional Table/Raw switcher for delimited text files (CSV/TSV). */
  rawToggle?: { showingRaw: boolean; onToggle: () => void };
  className?: string;
}) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();

  const visibleRows = useMemo(() => {
    if (!needle) return data.rows;
    return data.rows.filter((row) =>
      row.some((cell) => String(cell ?? '').toLowerCase().includes(needle)),
    );
  }, [data.rows, needle]);

  const startRow = data.totalRows === 0 ? 0 : data.offset + 1;
  const endRow = data.offset + data.rows.length;
  const canPrev = Boolean(onPageChange && data.offset > 0);
  const canNext = Boolean(onPageChange && data.offset + data.rows.length < data.totalRows);

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/15 px-3 py-1.5 text-[11px]">
        <div className="relative flex-1 min-w-[140px] max-w-xs">
          <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter visible rows…"
            aria-label="Filter rows"
            className="h-6 w-full rounded-md border border-border/25 bg-black/25 pl-6 pr-2 text-[11px] text-foreground placeholder:text-muted-foreground/50 outline-none focus:border-primary/60"
          />
        </div>
        <span className="text-[10.5px] text-muted-foreground tabular-nums">
          {data.totalRows === 0
            ? 'Empty sheet'
            : needle
              ? `${visibleRows.length} of ${data.rows.length} shown`
              : `${startRow.toLocaleString()}–${endRow.toLocaleString()} of ${data.totalRows.toLocaleString()} rows · ${data.columns.length} cols`}
        </span>
        {(canPrev || canNext) && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!canPrev}
              onClick={() => onPageChange?.(Math.max(0, data.offset - data.limit))}
              aria-label="Previous page"
              className="rounded border border-border/25 px-1.5 py-0.5 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-35"
            >
              <ChevronLeft size={12} />
            </button>
            <button
              type="button"
              disabled={!canNext}
              onClick={() => onPageChange?.(data.offset + data.limit)}
              aria-label="Next page"
              className="rounded border border-border/25 px-1.5 py-0.5 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-35"
            >
              <ChevronRight size={12} />
            </button>
          </div>
        )}
        {rawToggle && (
          <button
            type="button"
            onClick={rawToggle.onToggle}
            className="rounded-md border border-border/25 px-2 py-0.5 text-[10.5px] text-muted-foreground hover:bg-white/5 hover:text-foreground"
          >
            {rawToggle.showingRaw ? 'Table view' : 'Raw text'}
          </button>
        )}
      </div>

      {/* Sheet tabs for multi-sheet workbooks */}
      {data.sheets.length > 1 && (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border/15 bg-black/20 px-2 py-1">
          {data.sheets.map((s) => {
            const active = s.name === data.activeSheet;
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => onSheetChange?.(s.name)}
                className={cn(
                  'shrink-0 rounded-md px-2.5 py-1 text-[11px] transition-colors',
                  active
                    ? 'bg-primary/20 font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-white/5 hover:text-foreground',
                )}
              >
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Table grid */}
      <div className="min-h-0 flex-1 overflow-auto">
        {data.columns.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">No cells found in this sheet.</p>
        ) : (
          <table className="w-full border-collapse text-[11.5px]">
            <thead className="sticky top-0 z-10 bg-black/80 backdrop-blur-md">
              <tr className="border-b border-white/10">
                <th className="w-10 select-none border-r border-white/5 px-2 py-1.5 text-right font-mono text-[10px] text-muted-foreground/50">
                  #
                </th>
                {data.columns.map((col, idx) => (
                  <th
                    key={idx}
                    className="whitespace-nowrap border-r border-white/5 px-2.5 py-1.5 text-left font-medium text-foreground/90 last:border-r-0"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-white/[0.05] hover:bg-white/[0.03]">
                  <td className="select-none border-r border-white/5 px-2 py-1 text-right font-mono text-[10px] text-muted-foreground/45 tabular-nums">
                    {data.offset + rIdx + 1}
                  </td>
                  {data.columns.map((_, cIdx) => {
                    const val = row[cIdx] ?? '';
                    const numeric = isNumericCell(val);
                    return (
                      <td
                        key={cIdx}
                        className={cn(
                          'max-w-[320px] truncate border-r border-white/[0.04] px-2.5 py-1 text-foreground/85 last:border-r-0',
                          numeric && 'text-right font-mono tabular-nums',
                        )}
                        title={String(val)}
                      >
                        {String(val)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data.truncated && !canNext && (
        <p className="border-t border-border/15 px-3 py-1 text-[10px] text-amber-300/80">
          Preview is bounded for speed — download the file for the complete dataset.
        </p>
      )}
    </div>
  );
}

export function OfficeDocViewer({
  data,
  className,
}: {
  data: OfficeDocPreview;
  className?: string;
}) {
  return (
    <div className={cn('min-h-0 flex-1 overflow-auto p-4 space-y-3 text-[12.5px] leading-relaxed text-foreground/90', className)}>
      {data.blocks.length === 0 ? (
        <p className="text-xs text-muted-foreground">No text content found in this document.</p>
      ) : (
        data.blocks.map((block, idx) => {
          if (block.type === 'heading') {
            const cls =
              block.level === 1
                ? 'text-base font-semibold text-foreground pt-2'
                : block.level === 2
                  ? 'text-sm font-semibold text-foreground pt-1.5'
                  : 'text-xs font-semibold text-foreground/95 pt-1';
            return <div key={idx} className={cls}>{block.text}</div>;
          }
          if (block.type === 'table' && block.rows && block.rows.length > 0) {
            const [head, ...body] = block.rows;
            return (
              <div key={idx} className="overflow-auto rounded-lg glass-card-subtle">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="bg-black/40">
                    <tr>
                      {head.map((cell, ci) => (
                        <th key={ci} className="border-b border-white/10 px-2 py-1 text-left font-medium text-foreground/85">
                          {String(cell)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {body.map((r, ri) => (
                      <tr key={ri} className="border-b border-white/5">
                        {r.map((cell, ci) => (
                          <td key={ci} className="px-2 py-1 text-foreground/80">{String(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
          return <p key={idx} className="whitespace-pre-wrap">{block.text}</p>;
        })
      )}
      {data.truncated && (
        <p className="pt-2 text-[10.5px] text-amber-300/80">
          Document preview truncated — download the file to read everything.
        </p>
      )}
    </div>
  );
}

export function OfficeSlidesViewer({
  data,
  className,
}: {
  data: OfficeSlidesPreview;
  className?: string;
}) {
  return (
    <div className={cn('min-h-0 flex-1 overflow-auto p-3 space-y-3', className)}>
      {data.slides.length === 0 ? (
        <p className="text-xs text-muted-foreground">No slides found in this presentation.</p>
      ) : (
        data.slides.map((slide) => (
          <div key={slide.number} className="rounded-xl glass-card-subtle p-3.5 space-y-2">
            <div className="flex items-center gap-2 border-b border-white/10 pb-1.5">
              <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] text-foreground/80 tabular-nums">
                {slide.number} / {data.slideCount}
              </span>
              <h4 className="truncate text-xs font-semibold text-foreground">{slide.title}</h4>
            </div>
            {slide.texts.map((t, ti) => (
              <p key={ti} className="whitespace-pre-wrap text-[12px] leading-relaxed text-foreground/85">{t}</p>
            ))}
            {slide.tables.map((rows, tIdx) => (
              <div key={tIdx} className="overflow-auto rounded-lg border border-white/10">
                <table className="w-full border-collapse text-[11px]">
                  <tbody>
                    {rows.map((r, ri) => (
                      <tr key={ri} className="border-b border-white/5 last:border-b-0">
                        {r.map((cell, ci) => (
                          <td key={ci} className="px-2 py-1 text-foreground/80">{String(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        ))
      )}
      {data.truncated && (
        <p className="text-[10.5px] text-amber-300/80">
          Showing first {data.slides.length} of {data.slideCount} slides.
        </p>
      )}
    </div>
  );
}
