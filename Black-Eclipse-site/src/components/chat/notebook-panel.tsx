'use client';

import { createPortal } from 'react-dom';
import { Code, FileText, Loader2, Play, Plus, RefreshCw, Sparkles, X } from '@/lib/icons';
import { useT } from '@/lib/i18n/use-t';
import type { NotebookCell, NotebookCellType } from '@/lib/chat/notebook-types';
import { NotebookCellView } from './notebook-cell';

export interface NotebookPanelProps {
  cells: NotebookCell[];
  busy: boolean;
  notice: string | null;
  onClose: () => void;
  onAdd: (cellType?: NotebookCellType, initialSource?: string) => void;
  onRun: (id: string) => void;
  onRunAll: () => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onChange: (id: string, source: string) => void;
  onDelete: (id: string) => void;
  onRestart: () => void;
  onAskAgent?: (prompt: string) => void;
}

const QUANT_TEMPLATES: Array<{ label: string; description: string; source: string }> = [
  {
    label: 'SMA Crossover Backtest',
    description: 'Vectorized moving-average strategy with Sharpe & max drawdown',
    source: [
      'import math',
      '# Synthetic daily price series (replace with your dataset)',
      'prices = [100.0]',
      'for i in range(1, 252):',
      '    drift = 0.0004 + 0.012 * math.sin(i / 14.0)',
      '    prices.append(round(prices[-1] * (1 + drift), 4))',
      '',
      'fast, slow = 10, 30',
      'equity = [1.0]',
      'for i in range(slow, len(prices)):',
      '    sma_f = sum(prices[i-fast:i]) / fast',
      '    sma_s = sum(prices[i-slow:i]) / slow',
      '    ret = (prices[i] / prices[i-1]) - 1.0',
      '    pos = 1.0 if sma_f > sma_s else 0.0',
      '    equity.append(equity[-1] * (1 + pos * ret))',
      '',
      'peak, max_dd = equity[0], 0.0',
      'for e in equity:',
      '    peak = max(peak, e)',
      '    max_dd = min(max_dd, (e - peak) / peak)',
      '',
      'result = {',
      '    "total_return_pct": round((equity[-1] - 1) * 100, 2),',
      '    "max_drawdown_pct": round(max_dd * 100, 2),',
      '    "bars_tested": len(equity),',
      '}',
    ].join('\n'),
  },
  {
    label: 'Portfolio Risk & Sharpe',
    description: 'Annualized return, volatility, and Sharpe ratio summary',
    source: [
      'import math',
      'returns = [0.012, -0.004, 0.008, 0.015, -0.009, 0.006, 0.011, -0.002]',
      'mean_r = sum(returns) / len(returns)',
      'var_r = sum((r - mean_r) ** 2 for r in returns) / max(1, len(returns) - 1)',
      'vol = math.sqrt(var_r)',
      'sharpe = (mean_r / vol) * math.sqrt(252) if vol > 0 else 0.0',
      '',
      'result = {',
      '    "mean_daily_pct": round(mean_r * 100, 3),',
      '    "daily_vol_pct": round(vol * 100, 3),',
      '    "ann_sharpe": round(sharpe, 2),',
      '    "observations": len(returns),',
      '}',
    ].join('\n'),
  },
  {
    label: 'Parameter Sweep Table',
    description: 'Compare lookback windows in a structured table',
    source: [
      'windows = [5, 10, 20, 50]',
      'rows = []',
      'for w in windows:',
      '    rows.append({"window": w, "est_turnover": round(252 / w, 1), "decay_half_life": round(w * 0.7, 1)})',
      'result = {"sweep": rows}',
    ].join('\n'),
  },
];

/**
 * The conversation's Jupyter-style quantitative research notebook.
 * Portaled to <body> so `.glass-card-strong` blurs the real page behind it
 * (Black-Eclipse frosted-glass rule 3: never nest under a backdrop root).
 */
export function NotebookPanel(props: NotebookPanelProps) {
  const t = useT();
  if (typeof document === 'undefined') return null;

  const hasCodeCells = props.cells.some((c) => (c.cellType ?? 'code') === 'code');

  return createPortal(
    <div
      className="fixed inset-0 z-[280] flex justify-end bg-black/20"
      role="dialog"
      aria-modal="true"
      aria-label={t('notebook.title')}
    >
      <button
        type="button"
        aria-label={t('notebook.close')}
        className="flex-1 cursor-default"
        onClick={props.onClose}
      />
      <aside className="glass-card-strong flex h-full w-full max-w-[760px] flex-col border-l border-white/15 dark:border-white/10">
        <header className="flex items-center gap-2.5 border-b border-white/10 px-4 py-3">
          <span className="glass-card-subtle flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-primary">
            <Code size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold tracking-tight text-foreground">{t('notebook.title')}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {t('notebook.subtitle')} · Shift+Enter to run cell
            </p>
          </div>
          {hasCodeCells && (
            <button
              type="button"
              onClick={props.onRunAll}
              disabled={props.busy}
              className="flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3 py-1.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/25 disabled:opacity-40 cursor-pointer"
              title="Run all code cells in order"
            >
              {props.busy ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
              Run All
            </button>
          )}
          <button
            type="button"
            onClick={props.onRestart}
            disabled={props.busy}
            className="glass-card-subtle flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw size={11} />
            {t('notebook.restart')}
          </button>
          <button
            type="button"
            onClick={props.onClose}
            aria-label={t('notebook.close')}
            className="glass-card-subtle flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
          >
            <X size={13} />
          </button>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
          {props.cells.length === 0 ? (
            <div className="space-y-4">
              <div className="glass-card-subtle rounded-2xl border border-dashed border-white/15 p-5 text-center">
                <p className="text-xs text-muted-foreground">{t('notebook.empty')}</p>
              </div>
              <div className="space-y-2">
                <p className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                  <Sparkles size={11} className="text-primary" />
                  Quick-start quant templates
                </p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {QUANT_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => props.onAdd('code', tpl.source)}
                      className="glass-card-subtle rounded-xl p-3 text-left transition-all hover:border-primary/40 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <p className="text-xs font-medium text-foreground">{tpl.label}</p>
                      <p className="mt-1 text-[10px] leading-snug text-muted-foreground">{tpl.description}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            props.cells.map((cell, index) => (
              <NotebookCellView
                key={cell.id}
                cell={cell}
                index={index}
                total={props.cells.length}
                busy={props.busy}
                onChange={props.onChange}
                onRun={props.onRun}
                onMove={props.onMove}
                onDelete={props.onDelete}
                onAskAgent={props.onAskAgent}
              />
            ))
          )}
          {props.notice && (
            <p className="glass-card-subtle rounded-xl px-3 py-2 text-[11px] text-muted-foreground">
              {props.notice}
            </p>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-white/10 px-3.5 py-3">
          <button
            type="button"
            onClick={() => props.onAdd('code')}
            disabled={props.busy}
            className="glass-card-subtle flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer"
          >
            {props.busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            {t('notebook.addCell')}
          </button>
          <button
            type="button"
            onClick={() => props.onAdd('markdown')}
            disabled={props.busy}
            className="glass-card-subtle flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 cursor-pointer"
            title="Add a Markdown research note cell"
          >
            <FileText size={12} />
            + Note
          </button>
        </footer>
      </aside>
    </div>,
    document.body,
  );
}
