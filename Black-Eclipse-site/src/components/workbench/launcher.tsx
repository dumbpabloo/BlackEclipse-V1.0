'use client';

// ── Workbench — Launcher ─────────────────────────────────────────────────────
// The menu from the right-sidebar reference: tools first, then the live
// Background Tasks group. Selecting a tool swaps the same panel; the header's
// back arrow returns here.

import { ListChecks, Search } from '@/lib/icons';
import { useCommandStore } from '@/lib/search/store';
import { WORKBENCH_VIEWS } from './views';
import { BackgroundTaskRow } from './background-tasks-panel';
import type { BackgroundTask } from '@/lib/workbench/background-tasks';
import type { WorkbenchView } from '@/lib/workbench/store';

const TASK_PREVIEW = 3;

export function WorkbenchLauncher({
  tasks,
  onOpenView,
  onOpenConversation,
  notebookEnabled = true,
}: {
  tasks: BackgroundTask[];
  onOpenView: (view: WorkbenchView) => void;
  onOpenConversation?: (id: string) => void;
  /** Notebook is only offered for conversations that involve code. */
  notebookEnabled?: boolean;
}) {
  const views = notebookEnabled
    ? WORKBENCH_VIEWS
    : WORKBENCH_VIEWS.filter((view) => view.id !== 'notebook');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pt-2">
        <button
          type="button"
          onClick={() => {
            useCommandStore.getState().setOpen(true);
          }}
          className="flex w-full items-center gap-2 rounded-full border border-border/25 bg-white/[0.03] px-3 py-1.5 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
          title="Search or run a command"
        >
          <Search size={12} className="shrink-0" />
          <span className="truncate">Search or enter a URL</span>
        </button>
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2">
        <p className="px-2 pb-1 text-[10px] uppercase tracking-[0.14em] text-muted-foreground/60">Tools</p>
        <ul className="space-y-0.5">
          {views.map((view) => (
            <li key={view.id}>
              <button
                type="button"
                onClick={() => onOpenView(view.id)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.05]"
              >
                <view.icon size={14} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-foreground">{view.label}</span>
                  <span className="block truncate text-[10.5px] text-muted-foreground/70">{view.hint}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>

        <div className="mt-4 border-t border-border/10 pt-3">
          <div className="flex items-center justify-between px-2 pb-1">
            <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground/60">
              Background Tasks{tasks.length > 0 ? ` ${tasks.length}` : ''}
            </p>
            {tasks.length > TASK_PREVIEW && (
              <button
                type="button"
                onClick={() => onOpenView('tasks')}
                className="text-[10.5px] text-muted-foreground hover:text-foreground"
              >
                See all
              </button>
            )}
          </div>
          {tasks.length === 0 ? (
            <p className="px-2 py-1 text-[11px] text-muted-foreground/60">Nothing running right now.</p>
          ) : (
            <div className="space-y-0.5">
              {tasks.slice(0, TASK_PREVIEW).map((task) => (
                <BackgroundTaskRow
                  key={task.id}
                  task={task}
                  compact
                  onOpenConversation={onOpenConversation}
                />
              ))}
              {tasks.length > TASK_PREVIEW && (
                <button
                  type="button"
                  onClick={() => onOpenView('tasks')}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11px] text-muted-foreground hover:bg-white/[0.05] hover:text-foreground"
                >
                  <ListChecks size={12} className="shrink-0" />
                  <span>See all {tasks.length} tasks</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
