'use client';

// Cross-surface handoff into the conversation notebook. Chat surfaces already
// hold a NotebookContext; in-app charts (Dashboard, Backtest, PythonChart) do
// not, so they either use the mounted bridge handle or queue a seed and route
// to Chat so the NotebookProvider consumes it as soon as it is available.

import { navigateTo } from '@/lib/sdk/navigate';
import { useWorkbenchStore } from '@/lib/workbench/store';
import { useNotebookBridge, type NotebookChartSeed } from './notebook-workbench-bridge';
import { markNotebookEnabled } from './notebook-availability';

export const PENDING_NOTEBOOK_SEED_KEY = 'be_pending_notebook_seed_v1';
export const PENDING_NOTEBOOK_EVENT = 'eclipse:notebook-seed';

export function queueNotebookSeed(seed: NotebookChartSeed): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PENDING_NOTEBOOK_SEED_KEY, JSON.stringify(seed));
    }
  } catch {
    /* storage unavailable: the live event below still delivers when mounted */
  }
}

export function takePendingNotebookSeed(): NotebookChartSeed | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_NOTEBOOK_SEED_KEY);
    if (!raw) return null;
    window.localStorage.removeItem(PENDING_NOTEBOOK_SEED_KEY);
    const parsed = JSON.parse(raw) as Partial<NotebookChartSeed>;
    if (!parsed || typeof parsed.source !== 'string' || !parsed.source.trim()) return null;
    return {
      source: parsed.source,
      chartBlockId: typeof parsed.chartBlockId === 'string' ? parsed.chartBlockId : undefined,
      inputs:
        parsed.inputs && typeof parsed.inputs === 'object'
          ? (parsed.inputs as Record<string, unknown>)
          : {},
      unsupported: Array.isArray(parsed.unsupported)
        ? parsed.unsupported.filter((item): item is string => typeof item === 'string')
        : undefined,
    };
  } catch {
    return null;
  }
}

/** Open a chart's generated Python source in the conversation notebook. */
export function openChartInNotebook(seed: NotebookChartSeed): boolean {
  const active = useNotebookBridge.getState().active;
  if (active?.chatId && typeof active.createChartCell === 'function') {
    markNotebookEnabled(active.chatId);
    active.createChartCell(seed);
    useWorkbenchStore.getState().openView('notebook');
    return true;
  }
  queueNotebookSeed(seed);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PENDING_NOTEBOOK_EVENT, { detail: seed }));
    navigateTo({ tab: 'chat' });
  }
  return false;
}

/** Wake the notebook view after an existing active handle has added a cell. */
export function revealNotebook(): void {
  const active = useNotebookBridge.getState().active;
  if (active?.chatId) markNotebookEnabled(active.chatId);
  useWorkbenchStore.getState().openView('notebook');
}
