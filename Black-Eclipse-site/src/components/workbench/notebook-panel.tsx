'use client';

import { useState } from 'react';
import {
  Code,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from '@/lib/icons';
import { useNotebookBridge } from '@/lib/chat/notebook-workbench-bridge';
import { NotebookCellView } from '@/components/chat/notebook-cell';
import type { NotebookCell } from '@/lib/chat/notebook-types';

function exportIpynb(cells: NotebookCell[], chatId: string) {
  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { display_name: 'Python 3 (Black Eclipse)', language: 'python', name: 'python3' },
      language_info: { name: 'python', version: '3.12' },
    },
    cells: cells.map((cell) => {
      const lines = cell.source.split('\n').map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line));
      if ((cell.cellType ?? 'code') === 'markdown') {
        return { cell_type: 'markdown', metadata: {}, source: lines };
      }
      const outputs: Array<Record<string, unknown>> = [];
      if (cell.outputs?.stdout) {
        outputs.push({
          output_type: 'stream',
          name: 'stdout',
          text: String(cell.outputs.stdout).split('\n').map((l) => `${l}\n`),
        });
      }
      const plotly = cell.outputs?.__plotly_figures__;
      if (Array.isArray(plotly)) {
        for (const fig of plotly) {
          outputs.push({
            output_type: 'display_data',
            data: { 'application/vnd.plotly.v1+json': fig },
            metadata: {},
          });
        }
      }
      if (cell.error) {
        outputs.push({
          output_type: 'error',
          ename: 'ExecutionError',
          evalue: cell.error,
          traceback: [cell.error],
        });
      }
      return {
        cell_type: 'code',
        execution_count: cell.executionCount ?? null,
        metadata: {},
        source: lines,
        outputs,
      };
    }),
  };
  const blob = new Blob([JSON.stringify(nb, null, 2)], { type: 'application/x-ipynb+json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `eclipse-notebook-${chatId.slice(0, 12)}.ipynb`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NotebookPanel() {
  const active = useNotebookBridge((s) => s.active);
  const [collapseAll, setCollapseAll] = useState(false);

  if (!active || !active.chatId) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#0d1016] text-primary">
          <Code size={16} />
        </div>
        <p className="text-xs font-medium text-foreground">No active conversation</p>
        <p className="mt-1 max-w-[240px] text-[11px] text-muted-foreground">
          Open or start a chat to run Python &amp; Plotly cells in this conversation&apos;s kernel.
        </p>
      </div>
    );
  }

  const { cells, busy, notice, chatId } = active;
  const codeCount = cells.filter((c) => (c.cellType ?? 'code') === 'code').length;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Compact Jupyter-style toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/10 bg-[#0d1016]/80 px-3 py-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#141820] px-2 py-1 text-[10px] font-mono text-muted-foreground"
          title={busy ? 'Python kernel busy' : 'Python kernel idle'}
        >
          <span
            className={
              busy
                ? 'h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400'
                : 'h-1.5 w-1.5 rounded-full bg-emerald-400'
            }
          />
          {busy ? 'Running' : 'Python 3'}
        </span>

        <button
          type="button"
          onClick={active.runAllCells}
          disabled={busy || codeCount === 0}
          title="Run all code cells in order"
          className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/15 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/25 disabled:opacity-40 cursor-pointer"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
          Run All
        </button>

        <button
          type="button"
          onClick={active.clearOutputs}
          disabled={busy || cells.length === 0}
          title="Clear all cell outputs"
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          <Trash2 size={11} />
          Clear
        </button>

        <button
          type="button"
          onClick={() => setCollapseAll((prev) => !prev)}
          disabled={codeCount === 0}
          title={collapseAll ? 'Expand all code cells' : 'Collapse all code cells'}
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          {collapseAll ? <Eye size={11} /> : <EyeOff size={11} />}
          {collapseAll ? 'Show Code' : 'Hide Code'}
        </button>

        <button
          type="button"
          onClick={() => exportIpynb(cells, chatId)}
          disabled={cells.length === 0}
          title="Export as Jupyter .ipynb"
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          <Download size={11} />
          .ipynb
        </button>

        <button
          type="button"
          onClick={active.restart}
          disabled={busy}
          title="Restart Python kernel"
          className="ml-auto inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          <RefreshCw size={11} />
          Restart
        </button>
      </div>

      {notice && (
        <div className="shrink-0 border-b border-white/10 bg-primary/10 px-3 py-1.5 text-[11px] text-primary">
          {notice}
        </div>
      )}

      {/* Scrollable cells list — clean solid Jupyter cells, no glass-on-glass */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3">
        {cells.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-[#0d1016] p-6 text-center text-xs text-muted-foreground">
            No cells yet. Add a Python or Markdown cell below.
          </div>
        ) : (
          cells.map((cell, index) => (
            <NotebookCellView
              key={cell.id}
              cell={cell}
              index={index}
              total={cells.length}
              busy={busy}
              forceCodeHidden={collapseAll}
              onChange={active.updateSource}
              onRun={active.runCell}
              onMove={active.moveCell}
              onDelete={active.deleteCell}
              onDuplicate={active.duplicateCell}
              onInsertBelow={active.insertCellAfter}
              onAskAgent={active.onAskAgent}
            />
          ))
        )}
      </div>

      {/* Footer add-cell bar */}
      <div className="flex shrink-0 items-center gap-2 border-t border-white/10 bg-[#0d1016]/80 px-3 py-2">
        <button
          type="button"
          onClick={() => active.addCell('code')}
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 disabled:opacity-40 cursor-pointer"
        >
          <Plus size={11} />
          + Code
        </button>
        <button
          type="button"
          onClick={() => active.addCell('markdown')}
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#141820] px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
        >
          <FileText size={11} />
          + Markdown
        </button>
        <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">
          {cells.length} {cells.length === 1 ? 'cell' : 'cells'}
        </span>
      </div>
    </div>
  );
}
