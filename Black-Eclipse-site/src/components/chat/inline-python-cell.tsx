'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NotebookCell } from '@/lib/chat/notebook-types';
import { runNotebookCell } from '@/lib/harness/clients/notebook-client';
import { NotebookCellView } from './notebook-cell';
import { useNotebook } from './notebook-provider';

/**
 * A runnable Jupyter-style Python cell rendered directly in place of a
 * ```python``` code block inside a chat message.
 *
 * Clicking Run (or Shift+Enter) executes the cell against the conversation's
 * persistent Python kernel and shows stdout, tables, charts, or errors
 * immediately below the cell — never jumping to the bottom of the chat.
 */
export function InlinePythonCell({
  code,
  onAskAgent,
}: {
  code: string;
  onAskAgent?: (prompt: string) => void;
}) {
  const notebook = useNotebook();
  const chatId = notebook?.chatId ?? null;
  const cellIdRef = useRef<string>(
    `nb_inline_${Math.random().toString(36).slice(2, 12)}`,
  );
  const execCountRef = useRef(0);
  const autoRanRef = useRef(false);
  const [source, setSource] = useState(code);
  const [running, setRunning] = useState(false);
  const [cellState, setCellState] = useState<Partial<NotebookCell>>({
    status: 'idle',
    outputs: {},
    artifacts: [],
    figure: null,
    error: null,
    executionCount: null,
    durationMs: null,
  });

  const cell = useMemo<NotebookCell>(() => {
    const now = new Date().toISOString();
    return {
      id: cellIdRef.current,
      chatId: chatId ?? 'local',
      cellType: 'code',
      author: 'agent',
      source,
      language: 'python',
      status: cellState.status ?? 'idle',
      executionCount: cellState.executionCount ?? null,
      durationMs: cellState.durationMs ?? null,
      outputs: cellState.outputs ?? {},
      artifacts: cellState.artifacts ?? [],
      figure: cellState.figure ?? null,
      provenance: 'computed',
      error: cellState.error ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }, [chatId, source, cellState]);

  const handleRun = useCallback(async () => {
    if (!chatId || running) return;
    setRunning(true);
    setCellState((prev) => ({ ...prev, status: 'running', error: null }));
    try {
      const result = await runNotebookCell(chatId, cellIdRef.current, source, {});
      execCountRef.current += 1;
      setCellState({
        status: (result.status || 'failed') as NotebookCell['status'],
        executionCount: execCountRef.current,
        durationMs: result.durationMs ?? null,
        outputs: result.outputs,
        artifacts: result.artifacts,
        figure: result.figure,
        error: result.error,
      });
    } catch (err: unknown) {
      setCellState((prev) => ({
        ...prev,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Cell execution failed',
      }));
    } finally {
      setRunning(false);
    }
  }, [chatId, running, source]);

  useEffect(() => {
    if (!chatId || autoRanRef.current || !code.trim()) return;
    autoRanRef.current = true;
    void handleRun();
  }, [chatId, code, handleRun]);

  if (!chatId) return null;

  return (
    <div className="my-2 w-full">
      <NotebookCellView
        cell={cell}
        index={0}
        total={1}
        busy={running}
        onChange={(_, next) => setSource(next)}
        onRun={() => void handleRun()}
        onMove={() => {}}
        onDelete={() => {}}
        onAskAgent={onAskAgent}
      />
    </div>
  );
}
