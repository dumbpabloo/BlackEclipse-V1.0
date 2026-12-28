'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Code } from '@/lib/icons';
import { useT } from '@/lib/i18n/use-t';
import type { NotebookCell, NotebookCellType } from '@/lib/chat/notebook-types';
import { useNotebookBridge } from '@/lib/chat/notebook-workbench-bridge';
import { markNotebookEnabled, useNotebookForced } from '@/lib/chat/notebook-availability';
import { PENDING_NOTEBOOK_EVENT, takePendingNotebookSeed } from '@/lib/chat/notebook-handoff';
import { useWorkbenchStore } from '@/lib/workbench/store';
import {
  readNotebook,
  restartNotebookKernel,
  runNotebookCell,
  saveNotebook,
} from '@/lib/harness/clients/notebook-client';

export interface ChartCellSeed {
  source: string;
  chartBlockId?: string;
  inputs: Record<string, unknown>;
  unsupported?: string[];
}

export interface NotebookContextValue {
  chatId: string | null;
  cells: NotebookCell[];
  /** True only for code conversations (or explicit notebook opt-in). */
  enabled: boolean;
  isOpen: boolean;
  busy: boolean;
  open: () => void;
  close: () => void;
  addCell: (cellType?: NotebookCellType, initialSource?: string, groupId?: string) => void;
  syncAgentCells: (incoming: NotebookCell[], groupId?: string) => void;
  openWithCode: (source: string) => void;
  createChartCell: (seed: ChartCellSeed) => void;
  updateSource: (id: string, source: string) => void;
  runCell: (id: string) => void;
  runAllCells: () => void;
  runGroup: (groupId: string) => void;
  moveCell: (id: string, direction: 'up' | 'down') => void;
  deleteCell: (id: string) => void;
  restart: () => void;
}

const NotebookContext = createContext<NotebookContextValue | null>(null);

/** The notebook for the conversation around this subtree, or null outside it. */
export function useNotebook(): NotebookContextValue | null {
  return useContext(NotebookContext);
}

function newId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : Math.random().toString(36).slice(2, 18);
  return `nb_${random}`;
}

function templateSource(): string {
  return [
    '# A cell in this conversation.',
    '# Variables you define here stay available to later cells.',
    'total = 1 + 1',
    'result = {"total": total}',
  ].join('\n');
}

function makeCell(chatId: string, source: string, extra: Partial<NotebookCell> = {}): NotebookCell {
  const now = new Date().toISOString();
  return {
    id: newId(),
    chatId,
    source,
    language: 'python',
    status: 'idle',
    outputs: {},
    artifacts: [],
    figure: null,
    provenance: 'computed',
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

/** A small composer/header action that opens the current notebook. */
export function NotebookButton({ className }: { className?: string }) {
  const t = useT();
  const notebook = useNotebook();
  if (!notebook || !notebook.chatId || !notebook.enabled) return null;
  return (
    <button
      type="button"
      onClick={notebook.open}
      title={t('notebook.title')}
      className={className ?? 'flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground'}
    >
      <Code size={12} />
      <span className="hidden sm:inline">{t('notebook.title')}</span>
      {notebook.cells.length > 0 && (
        <span className="text-muted-foreground/60">{notebook.cells.length}</span>
      )}
    </button>
  );
}

export function NotebookProvider({
  chatId,
  codeEnabled = false,
  onAskAgent,
  children,
}: {
  chatId: string | null;
  /** True when the conversation transcript shows real code activity. */
  codeEnabled?: boolean;
  onAskAgent?: (prompt: string) => void;
  children: ReactNode;
}) {
  const t = useT();
  const forced = useNotebookForced(chatId);
  const enabled = Boolean(chatId) && (codeEnabled || forced);
  const [cells, setCells] = useState<NotebookCell[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const cellsRef = useRef<NotebookCell[]>([]);
  cellsRef.current = cells;
  const execCounterRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedChatRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (loadedChatRef.current !== chatId) {
      loadedChatRef.current = chatId;
      cellsRef.current = [];
      setCells([]);
    }
    if (!chatId || !enabled) {
      return () => { cancelled = true; };
    }
    void readNotebook(chatId)
      .then((document) => {
        if (cancelled) return;
        // Keep any cell already authored live/user-side while the read was in
        // flight; persisted cells fill the rest in their stored order.
        const current = cellsRef.current;
        if (current.length === 0) {
          cellsRef.current = document.cells;
          setCells(document.cells);
          return;
        }
        const byId = new Map(document.cells.map((cell) => [cell.id, cell] as const));
        for (const cell of current) byId.set(cell.id, cell);
        const merged = [...byId.values()];
        cellsRef.current = merged;
        setCells(merged);
      })
      .catch(() => {
        if (!cancelled) setNotice(t('notebook.saveFailed'));
      });
    return () => {
      cancelled = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [chatId, enabled, t]);

  const persist = useCallback((next: NotebookCell[], immediate = true) => {
    if (!chatId) return;
    const write = () => {
      void saveNotebook(chatId, next).catch(() => setNotice(t('notebook.saveFailed')));
    };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (immediate) write();
    else saveTimer.current = setTimeout(write, 600);
  }, [chatId, t]);

  const commit = useCallback((next: NotebookCell[], immediate = true) => {
    setCells(next);
    cellsRef.current = next;
    persist(next, immediate);
  }, [persist]);

  const open = useCallback(() => {
    if (!chatId) return;
    markNotebookEnabled(chatId);
    if (cellsRef.current.length === 0) {
      commit([makeCell(chatId, templateSource(), { cellType: 'code', author: 'user' })]);
    }
    setIsOpen(true);
    useWorkbenchStore.getState().openView('notebook');
  }, [chatId, commit]);
  const close = useCallback(() => {
    setIsOpen(false);
    useWorkbenchStore.getState().setOpen(false);
  }, []);

  const insertCellAfter = useCallback((afterId: string, cellType: NotebookCellType = 'code') => {
    if (!chatId) return;
    const list = [...cellsRef.current];
    const idx = list.findIndex((c) => c.id === afterId);
    const defaultSrc =
      cellType === 'markdown'
        ? '### Research Note\nDocument your hypothesis, parameters, or observations here.'
        : templateSource();
    const fresh = makeCell(chatId, defaultSrc, { cellType, author: 'user' });
    if (idx === -1) list.push(fresh);
    else list.splice(idx + 1, 0, fresh);
    commit(list);
  }, [chatId, commit]);

  const duplicateCell = useCallback((id: string) => {
    if (!chatId) return;
    const list = [...cellsRef.current];
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return;
    const src = list[idx];
    const copy = makeCell(chatId, src.source, {
      cellType: src.cellType,
      author: 'user',
      inputs: src.inputs,
    });
    list.splice(idx + 1, 0, copy);
    commit(list);
  }, [chatId, commit]);

  const clearOutputs = useCallback(() => {
    const cleared = cellsRef.current.map((cell) => ({
      ...cell,
      status: 'idle' as const,
      executionCount: null,
      durationMs: null,
      outputs: {},
      artifacts: [],
      figure: null,
      error: null,
    }));
    commit(cleared);
  }, [commit]);

  const addCell = useCallback((cellType: NotebookCellType = 'code', initialSource?: string, groupId?: string) => {
    if (!chatId) return;
    const defaultSrc =
      initialSource ??
      (cellType === 'markdown'
        ? '### Research Note\nDocument your hypothesis, parameters, or observations here.'
        : templateSource());
    commit([...cellsRef.current, makeCell(chatId, defaultSrc, { cellType, author: 'user', groupId })]);
  }, [chatId, commit]);

  const syncAgentCells = useCallback((incoming: NotebookCell[], groupId?: string) => {
    if (!chatId || incoming.length === 0) return;
    markNotebookEnabled(chatId);
    let changed = false;
    const next = [...cellsRef.current];
    for (const raw of incoming) {
      const cell: NotebookCell = {
        ...raw,
        chatId,
        author: raw.author ?? 'agent',
        groupId: raw.groupId ?? groupId,
      };
      const idx = next.findIndex((c) => c.id === cell.id);
      if (idx === -1) {
        next.push(cell);
        changed = true;
      } else {
        const prev = next[idx];
        // Update when the agent is streaming a newer status/output/source.
        if (
          prev.status !== cell.status ||
          prev.source !== cell.source ||
          prev.error !== cell.error ||
          prev.executionCount !== cell.executionCount ||
          prev.savedTo !== cell.savedTo
        ) {
          next[idx] = { ...prev, ...cell };
          changed = true;
        }
      }
    }
    if (changed) {
      commit(next, false);
    }
  }, [chatId, commit]);

  const openWithCode = useCallback((source: string) => {
    if (!chatId) return;
    markNotebookEnabled(chatId);
    const trimmed = source.trim();
    if (!trimmed) {
      setIsOpen(true);
      useWorkbenchStore.getState().openView('notebook');
      return;
    }
    const existing = cellsRef.current.find(
      (c) => (c.cellType ?? 'code') === 'code' && c.source.trim() === trimmed,
    );
    if (!existing) {
      commit([...cellsRef.current, makeCell(chatId, trimmed, { cellType: 'code' })]);
    }
    setIsOpen(true);
    useWorkbenchStore.getState().openView('notebook');
  }, [chatId, commit]);

  const moveCell = useCallback((id: string, direction: 'up' | 'down') => {
    const list = [...cellsRef.current];
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return;
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= list.length) return;
    const [item] = list.splice(idx, 1);
    list.splice(target, 0, item);
    commit(list);
  }, [commit]);

  const createChartCell = useCallback((seed: ChartCellSeed) => {
    if (!chatId) return;
    markNotebookEnabled(chatId);
    const cell = makeCell(chatId, seed.source, {
      chartBlockId: seed.chartBlockId,
      inputs: seed.inputs,
    });
    commit([...cellsRef.current, cell]);
    setIsOpen(true);
    useWorkbenchStore.getState().openView('notebook');
    setNotice(
      seed.unsupported?.length
        ? t('notebook.unsupported', { what: seed.unsupported.join(', ') })
        : t('notebook.startingScript'),
    );
  }, [chatId, commit, t]);

  // Consume a chart seed handed off by a non-chat surface (PythonChart) once
  // this provider is mounted, or immediately if the chat is already mounted.
  useEffect(() => {
    if (!chatId) return;
    const consume = (detail?: unknown) => {
      const seed =
        detail && typeof detail === 'object' && 'source' in detail
          ? (detail as { source: string; chartBlockId?: string; inputs?: Record<string, unknown>; unsupported?: string[] })
          : takePendingNotebookSeed();
      if (!seed || typeof seed.source !== 'string' || !seed.source.trim()) return;
      createChartCell({
        source: seed.source,
        chartBlockId: seed.chartBlockId,
        inputs: seed.inputs ?? {},
        unsupported: seed.unsupported,
      });
    };
    consume();
    const onPending = (event: Event) => {
      consume((event as CustomEvent).detail);
    };
    window.addEventListener(PENDING_NOTEBOOK_EVENT, onPending);
    return () => window.removeEventListener(PENDING_NOTEBOOK_EVENT, onPending);
  }, [chatId, createChartCell]);

  const updateSource = useCallback((id: string, source: string) => {
    const next = cellsRef.current.map((cell) =>
      cell.id === id ? { ...cell, source, updatedAt: new Date().toISOString() } : cell,
    );
    commit(next, false);
  }, [commit]);

  const deleteCell = useCallback((id: string) => {
    commit(cellsRef.current.filter((cell) => cell.id !== id));
  }, [commit]);

  const executeOne = useCallback(async (id: string) => {
    if (!chatId) return;
    const cell = cellsRef.current.find((item) => item.id === id);
    if (!cell || (cell.cellType ?? 'code') === 'markdown') return;
    const running = cellsRef.current.map((item) =>
      item.id === id ? { ...item, status: 'running' as const, error: null } : item,
    );
    commit(running);
    try {
      const result = await runNotebookCell(chatId, cell.id, cell.source, cell.inputs ?? {});
      execCounterRef.current += 1;
      const count = execCounterRef.current;
      const next = cellsRef.current.map((item) =>
        item.id === id
          ? {
              ...item,
              status: (result.status || 'failed') as NotebookCell['status'],
              executionCount: count,
              durationMs: result.durationMs ?? null,
              outputs: result.outputs,
              artifacts: result.artifacts,
              figure: result.figure,
              error: result.error,
              updatedAt: new Date().toISOString(),
            }
          : item,
      );
      commit(next);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('notebook.runFailed');
      const next = cellsRef.current.map((item) =>
        item.id === id
          ? { ...item, status: 'failed' as const, error: message, updatedAt: new Date().toISOString() }
          : item,
      );
      commit(next);
    }
  }, [chatId, commit, t]);

  const runCell = useCallback((id: string) => {
    if (!chatId || busy) return;
    setBusy(true);
    setNotice(null);
    void executeOne(id).finally(() => setBusy(false));
  }, [busy, chatId, executeOne]);

  const runAllCells = useCallback(() => {
    if (!chatId || busy) return;
    const codeIds = cellsRef.current
      .filter((c) => (c.cellType ?? 'code') === 'code')
      .map((c) => c.id);
    if (codeIds.length === 0) return;
    setBusy(true);
    setNotice(null);
    void (async () => {
      for (const id of codeIds) {
        await executeOne(id);
      }
    })().finally(() => setBusy(false));
  }, [busy, chatId, executeOne]);

  const runGroup = useCallback((groupId: string) => {
    if (!chatId || busy) return;
    const codeIds = cellsRef.current
      .filter((c) => c.groupId === groupId && (c.cellType ?? 'code') === 'code')
      .map((c) => c.id);
    if (codeIds.length === 0) return;
    setBusy(true);
    setNotice(null);
    void (async () => {
      for (const id of codeIds) {
        await executeOne(id);
      }
    })().finally(() => setBusy(false));
  }, [busy, chatId, executeOne]);

  const restart = useCallback(() => {
    if (!chatId || busy) return;
    setBusy(true);
    setNotice(null);
    void restartNotebookKernel(chatId)
      .then(() => {
        execCounterRef.current = 0;
        setNotice(t('notebook.restarted'));
      })
      .catch(() => setNotice(t('notebook.restartFailed')))
      .finally(() => setBusy(false));
  }, [busy, chatId, t]);

  useEffect(() => {
    useNotebookBridge.getState().setActive({
      chatId,
      cells,
      busy,
      notice,
      addCell,
      createChartCell,
      openWithCode,
      insertCellAfter,
      duplicateCell,
      updateSource,
      runCell,
      runAllCells,
      clearOutputs,
      moveCell,
      deleteCell,
      restart,
      onAskAgent,
    });
    return () => {
      useNotebookBridge.getState().setActive(null);
    };
  }, [
    chatId,
    cells,
    busy,
    notice,
    addCell,
    createChartCell,
    openWithCode,
    insertCellAfter,
    duplicateCell,
    updateSource,
    runCell,
    runAllCells,
    clearOutputs,
    moveCell,
    deleteCell,
    restart,
    onAskAgent,
  ]);

  return (
    <NotebookContext.Provider
      value={{
        chatId,
        cells,
        enabled,
        isOpen,
        busy,
        open,
        close,
        addCell,
        syncAgentCells,
        openWithCode,
        createChartCell,
        updateSource,
        runCell,
        runAllCells,
        runGroup,
        moveCell,
        deleteCell,
        restart,
      }}
    >
      {children}
    </NotebookContext.Provider>
  );
}
