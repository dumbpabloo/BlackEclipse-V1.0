'use client';

import { create } from 'zustand';
import type { NotebookCell, NotebookCellType } from './notebook-types';

export interface ActiveNotebookHandle {
  chatId: string | null;
  cells: NotebookCell[];
  busy: boolean;
  notice: string | null;
  addCell: (cellType?: NotebookCellType, initialSource?: string, groupId?: string) => void;
  insertCellAfter: (afterId: string, cellType?: NotebookCellType) => void;
  duplicateCell: (id: string) => void;
  updateSource: (id: string, source: string) => void;
  runCell: (id: string) => void;
  runAllCells: () => void;
  clearOutputs: () => void;
  moveCell: (id: string, direction: 'up' | 'down') => void;
  deleteCell: (id: string) => void;
  restart: () => void;
  onAskAgent?: (prompt: string) => void;
}

interface NotebookBridgeStore {
  active: ActiveNotebookHandle | null;
  setActive: (handle: ActiveNotebookHandle | null) => void;
}

export const useNotebookBridge = create<NotebookBridgeStore>((set) => ({
  active: null,
  setActive: (active) => set({ active }),
}));
