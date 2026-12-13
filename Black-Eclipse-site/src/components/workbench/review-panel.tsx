'use client';

// ── Workbench — Review ───────────────────────────────────────────────────────
// The active run's file changes. Reads the same global Agent Workspace store the
// chat stream feeds, so it works on any tab. No second diff engine.

import { FileText } from '@/lib/icons';
import { useWorkspaceStore } from '@/lib/agent-workspace/store';
import { ChangesPanel } from '@/components/agent-workspace/changes-panel';

export function ReviewPanel() {
  const runId = useWorkspaceStore((s) => s.runId);
  const changes = useWorkspaceStore((s) => s.state.changes);
  const status = useWorkspaceStore((s) => s.state.execution.status);

  if (!runId && changes.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <FileText size={22} className="text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">Nothing to review yet</p>
        <p className="max-w-[32ch] text-xs leading-relaxed text-muted-foreground">
          Start an agent run and its changed files will appear here as they land.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/10 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="uppercase tracking-wide">{status}</span>
        {runId && <span className="truncate font-mono text-[10px] text-muted-foreground/60">{runId}</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ChangesPanel changes={changes} />
      </div>
    </div>
  );
}
