'use client';

import { useEffect } from 'react';
import { Code, FileText, Loader2, Play, Plus, RefreshCw } from '@/lib/icons';
import { useT } from '@/lib/i18n/use-t';
import type { NotebookCell } from '@/lib/chat/notebook-types';
import { NotebookCellView } from './notebook-cell';
import { useNotebook } from './notebook-provider';

/**
 * Inline Colab-style notebook rendered directly inside a chat message.
 *
 * Agent-authored cells stream in via `turnCells` and are synced into the
 * conversation's `NotebookProvider` so the user can edit, re-run, add, reorder,
 * or delete any cell against the same persistent per-chat Python kernel.
 */
export function InlineNotebook({
  groupId,
  turnCells,
  onAskAgent,
}: {
  groupId?: string;
  turnCells?: NotebookCell[];
  onAskAgent?: (prompt: string) => void;
}) {
  const t = useT();
  const notebook = useNotebook();

  useEffect(() => {
    if (!notebook || !turnCells || turnCells.length === 0) return;
    notebook.syncAgentCells(turnCells, groupId);
  }, [notebook, turnCells, groupId]);

  // Prefer the live editable cells from NotebookProvider; fall back to the
  // turn's snapshot if rendered outside a NotebookProvider.
  const cells: NotebookCell[] = notebook
    ? groupId
      ? notebook.cells.filter((c) => c.groupId === groupId)
      : notebook.cells.filter((c) => !c.groupId)
    : (turnCells ?? []);

  if (cells.length === 0) return null;

  const hasCodeCells = cells.some((c) => (c.cellType ?? 'code') === 'code');
  const busy = notebook?.busy ?? false;

  return (
    <section
      aria-label={t('notebook.title')}
      className="glass-card-subtle mt-2.5 flex w-full flex-col gap-2.5 rounded-2xl border border-white/10 p-3"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <Code size={13} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold tracking-tight text-foreground">
            {t('notebook.title')}
            <span className="ml-1.5 font-normal text-muted-foreground">
              · {cells.length} {cells.length === 1 ? 'cell' : 'cells'}
            </span>
          </p>
        </div>
        {notebook && hasCodeCells && (
          <button
            type="button"
            onClick={() => (groupId ? notebook.runGroup(groupId) : notebook.runAllCells())}
            disabled={busy}
            className="flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/15 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/25 disabled:opacity-40 cursor-pointer"
            title="Run all code cells in order"
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
            Run All
          </button>
        )}
        {notebook && (
          <button
            type="button"
            onClick={notebook.restart}
            disabled={busy}
            className="glass-card-subtle flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw size={11} />
            {t('notebook.restart')}
          </button>
        )}
      </header>

      <div className="flex flex-col gap-2.5">
        {cells.map((cell, index) => (
          <div key={cell.id} className="flex flex-col gap-1">
            <NotebookCellView
              cell={cell}
              index={index}
              total={cells.length}
              busy={busy}
              onChange={(id, src) => notebook?.updateSource(id, src)}
              onRun={(id) => notebook?.runCell(id)}
              onMove={(id, dir) => notebook?.moveCell(id, dir)}
              onDelete={(id) => notebook?.deleteCell(id)}
              onAskAgent={onAskAgent}
            />
            {cell.savedTo && (
              <p className="px-2 text-[10.5px] text-emerald-400/90">
                Saved model to <span className="font-mono">{cell.savedTo}</span>
              </p>
            )}
          </div>
        ))}
      </div>

      {notebook && (
        <footer className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => notebook.addCell('code', undefined, groupId)}
            disabled={busy}
            className="glass-card-subtle flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
          >
            <Plus size={11} />
            {t('notebook.addCell')}
          </button>
          <button
            type="button"
            onClick={() => notebook.addCell('markdown', undefined, groupId)}
            disabled={busy}
            className="glass-card-subtle flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <FileText size={11} />
            + Note
          </button>
        </footer>
      )}
    </section>
  );
}
