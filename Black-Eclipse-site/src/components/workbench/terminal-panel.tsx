'use client';

// ── Workbench — Terminal ─────────────────────────────────────────────────────
// The workbench's terminal view: the same xterm shell and process/port/runtime
// panels the bottom dock uses, without the placement chrome (the workbench IS
// the right dock now). A new shell is one click, matching the dock.

import { useState } from 'react';
import { Cpu, Network, Boxes, Cloud, Plus, Terminal as TerminalIcon } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { ProcessPanel } from '@/components/terminal/process-panel';
import { PortPanel } from '@/components/terminal/port-panel';
import { ApplicationRuntimePanel } from '@/components/terminal/runtime-panel';
import { ProviderReadinessPanel } from '@/components/terminal/provider-panel';
import { XtermTerminal } from '@/components/terminal/xterm-terminal';
import { useTerminalStore, terminalOwnerId } from '@/lib/terminal/store';

type View = 'terminal' | 'processes' | 'ports' | 'applications' | 'providers';

const TABS: Array<{ id: View; label: string; icon: typeof TerminalIcon }> = [
  { id: 'terminal', label: 'Terminal', icon: TerminalIcon },
  { id: 'processes', label: 'Processes', icon: Cpu },
  { id: 'ports', label: 'Ports', icon: Network },
  { id: 'applications', label: 'Applications', icon: Boxes },
  { id: 'providers', label: 'Providers', icon: Cloud },
];

export function TerminalPanel() {
  const [view, setView] = useState<View>('terminal');
  const generation = useTerminalStore((s) => s.generation);
  const newShell = useTerminalStore((s) => s.newShell);
  const owner = `${terminalOwnerId()}-${generation}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/10 px-2 py-1.5 scrollbar-hide">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setView(tab.id)}
            title={tab.label}
            aria-label={tab.label}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] transition-colors',
              view === tab.id ? 'bg-white/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <tab.icon size={12} />
            <span className="hidden 2xl:inline">{tab.label}</span>
          </button>
        ))}
        {view === 'terminal' && (
          <button
            type="button"
            onClick={newShell}
            title="Open a new shell"
            aria-label="Open a new shell"
            className="ml-auto flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Plus size={11} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 p-1">
        {view === 'processes' ? (
          <ProcessPanel />
        ) : view === 'ports' ? (
          <PortPanel />
        ) : view === 'applications' ? (
          <ApplicationRuntimePanel />
        ) : view === 'providers' ? (
          <ProviderReadinessPanel />
        ) : (
          <XtermTerminal key={owner} owner={owner} fill />
        )}
      </div>
    </div>
  );
}
