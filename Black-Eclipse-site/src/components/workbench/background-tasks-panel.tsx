'use client';

// ── Workbench — Background Tasks ─────────────────────────────────────────────
// Live work from every harness source, normalized by `useBackgroundTasks`.
// Rows open the surface that owns the work; the launcher shows the first few and
// this view shows all of them.

import { ListChecks } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { BackgroundTask } from '@/lib/workbench/background-tasks';

const KIND_LABEL: Record<BackgroundTask['kind'], string> = {
  'chat-run': 'Agent',
  goal: 'Goal',
  job: 'Job',
};

export function openBackgroundTask(
  task: BackgroundTask,
  onOpenConversation?: (id: string) => void,
): void {
  if (task.conversationId && onOpenConversation) onOpenConversation(task.conversationId);
  window.dispatchEvent(new CustomEvent('be:navigate', { detail: { tab: task.tab } }));
}

export function BackgroundTaskRow({
  task,
  onOpenConversation,
  compact = false,
}: {
  task: BackgroundTask;
  onOpenConversation?: (id: string) => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => openBackgroundTask(task, onOpenConversation)}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-white/[0.05]',
        compact ? 'py-1' : 'py-1.5',
      )}
      title={task.title}
    >
      <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
        <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[12px] text-foreground/90">{task.title}</span>
      <span className="shrink-0 rounded border border-border/30 px-1 py-0.5 text-[9px] uppercase tracking-wide text-muted-foreground/70">
        {KIND_LABEL[task.kind]}
      </span>
    </button>
  );
}

export function BackgroundTasksPanel({
  tasks,
  onOpenConversation,
}: {
  tasks: BackgroundTask[];
  onOpenConversation?: (id: string) => void;
}) {
  if (tasks.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <ListChecks size={22} className="text-muted-foreground/40" />
        <p className="text-sm font-medium text-foreground">No background tasks</p>
        <p className="max-w-[30ch] text-xs leading-relaxed text-muted-foreground">
          Agent runs, goals and scheduled jobs appear here while they are working.
        </p>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <p className="px-2 pb-1 text-[10px] uppercase tracking-[0.14em] text-muted-foreground/60">
        {tasks.length} running
      </p>
      <div className="space-y-0.5">
        {tasks.map((task) => (
          <BackgroundTaskRow key={task.id} task={task} onOpenConversation={onOpenConversation} />
        ))}
      </div>
    </div>
  );
}
