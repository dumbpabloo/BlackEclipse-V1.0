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
 *     the Workbench now), so a saved terminal never disappears on boot.
 */
export function useTerminalShell(): void {
  useEffect(() => {
    hydrateTerminalStore();
    const terminal = useTerminalStore.getState();
    if (terminal.open && terminal.placement === 'right') {
      useWorkbenchStore.getState().openView('terminal');
    }
  }, []);
}
