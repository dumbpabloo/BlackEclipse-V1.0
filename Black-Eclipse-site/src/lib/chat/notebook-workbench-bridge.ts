'use client';

import { create } from 'zustand';
import type { NotebookCell, NotebookCellType } from './notebook-types';

export interface NotebookChartSeed {
  source: string;
  chartBlockId?: string;
  inputs: Record<string, unknown>;
  unsupported?: string[];
}

export interface ActiveNotebookHandle {
  chatId: string | null;
  cells: NotebookCell[];
  busy: boolean;
  notice: string | null;
  addCell: (cellType?: NotebookCellType, initialSource?: string, groupId?: string) => void;
  createChartCell: (seed: NotebookChartSeed) => void;
  openWithCode: (source: string) => void;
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
