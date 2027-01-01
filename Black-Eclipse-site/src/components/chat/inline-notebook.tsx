'use client';

import { useEffect } from 'react';
import type { NotebookCell } from '@/lib/chat/notebook-types';
import { useNotebook } from './notebook-provider';

/**
 * Syncs agent-authored notebook cells into the conversation's `NotebookProvider`.
 * The notebook UI lives exclusively in the right Workbench sidebar, never inline
 * in chat — so we avoid importing `NotebookCellView` into the boot chat bundle.
 */
export function InlineNotebook({
  groupId,
  turnCells,
}: {
  groupId?: string;
  turnCells?: NotebookCell[];
  onAskAgent?: (prompt: string) => void;
}) {
  const notebook = useNotebook();

  useEffect(() => {
    if (!notebook || !turnCells || turnCells.length === 0) return;
    notebook.syncAgentCells(turnCells, groupId);
  }, [notebook, turnCells, groupId]);

  return null;
}
