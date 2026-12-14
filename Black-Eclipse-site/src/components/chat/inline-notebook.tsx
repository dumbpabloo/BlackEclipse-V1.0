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

  // Notebook lives exclusively in the right Workbench sidebar, never inline in chat.
  return null;
}
