'use client';

import { useEffect } from 'react';
import { hydrateTerminalStore, useTerminalStore } from '@/lib/terminal/store';
import { useWorkbenchStore } from '@/lib/workbench/store';

/**
 * Wire the terminal dock into the app shell:
 *
 *   * hydrate the persisted open state / placement once on the client, so the
 *     docked regions reserve their space on first paint without a mismatch;
 *   * a persisted RIGHT placement reopens in the Workbench (the right dock is
 *     the Workbench now), so a saved terminal never disappears on boot;
 *   * tuck the terminal away in focus mode, where the shell is intentionally bare.
 */
export function useTerminalShell(focusMode: boolean): void {
  const open = useTerminalStore((s) => s.open);
  useEffect(() => {
    hydrateTerminalStore();
    const terminal = useTerminalStore.getState();
    if (terminal.open && terminal.placement === 'right') {
      useWorkbenchStore.getState().openView('terminal');
    }
  }, []);
  useEffect(() => {
    if (focusMode && open) useTerminalStore.getState().setOpen(false);
  }, [focusMode, open]);
}
