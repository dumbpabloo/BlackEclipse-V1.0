'use client';

// ── Workbench sidebar ────────────────────────────────────────────────────────
// The shell's ONE right-side surface. Mounted inside the main column, below the
// tab header, so it opens under the tabs instead of beside the whole window.
// Closed-by-default; the title-bar button or Ctrl+Alt+B opens it.

import { useEffect, useRef, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from 'react';
import dynamic from '@/lib/compat/next-dynamic';
import { ArrowLeft, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { canHandleKeyboardEvent } from '@/lib/keyboard';
import { isWorkbenchShortcut } from '@/lib/shortcuts';
import {
  useHydrateWorkbench,
  useWorkbenchStore,
  type WorkbenchContent,
} from '@/lib/workbench/store';
import { useBackgroundTasks, type ConversationTitle } from '@/lib/workbench/background-tasks';
import { workbenchViewMeta } from './views';
import { WorkbenchLauncher } from './launcher';
import { ReviewPanel } from './review-panel';
import { PluginsPanel } from './plugins-panel';
import { BackgroundTasksPanel } from './background-tasks-panel';

const NotebookPanel = dynamic(
  () => import('./notebook-panel').then((m) => m.NotebookPanel),
  { ssr: false },
);
const TerminalPanel = dynamic(
  () => import('./terminal-panel').then((m) => m.TerminalPanel),
  { ssr: false },
);
const SideQuestionPanel = dynamic(
  () => import('./side-question-panel').then((m) => m.SideQuestionPanel),
  { ssr: false },
);
const FilesPanel = dynamic(
  () => import('@/components/screens/canvas/dock-panels').then((m) => m.FilesPanel),
  { ssr: false },
);
const BrowserPanel = dynamic(
  () => import('@/components/screens/canvas/browser-panel').then((m) => m.BrowserPanel),
  { ssr: false },
);

const CONTENT: Record<Exclude<WorkbenchContent, 'tasks'>, ComponentType<{ onOpenConversation?: (id: string) => void }>> = {
  notebook: NotebookPanel,
  review: ReviewPanel,
  terminal: TerminalPanel,
  files: FilesPanel,
  browser: BrowserPanel,
  'side-question': SideQuestionPanel,
  plugins: PluginsPanel,
};

export function WorkbenchSidebar({
  conversations = [],
  onOpenConversation,
  hidden = false,
}: {
  conversations?: ReadonlyArray<ConversationTitle>;
  onOpenConversation?: (id: string) => void;
  /** Immersive surfaces hide the panel without losing its state. */
  hidden?: boolean;
}) {
  useHydrateWorkbench();
  const open = useWorkbenchStore((s) => s.open);
  const view = useWorkbenchStore((s) => s.view);
  const width = useWorkbenchStore((s) => s.width);
  const setWidth = useWorkbenchStore((s) => s.setWidth);
  const openView = useWorkbenchStore((s) => s.openView);
  const back = useWorkbenchStore((s) => s.back);
  const setOpen = useWorkbenchStore((s) => s.setOpen);
  const toggle = useWorkbenchStore((s) => s.toggle);
  const tasks = useBackgroundTasks(conversations);
  const [resizing, setResizing] = useState(false);
  const resizeStart = useRef<{ x: number; width: number } | null>(null);

  // Global chord: Ctrl+Alt+B toggles the panel from anywhere.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isWorkbenchShortcut(event) || !canHandleKeyboardEvent(event)) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggle]);

  const startResize = (event: ReactPointerEvent) => {
    resizeStart.current = { x: event.clientX, width };
    setResizing(true);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };
  const moveResize = (event: ReactPointerEvent) => {
    const start = resizeStart.current;
    if (!start) return;
    setWidth(start.width - (event.clientX - start.x));
  };
  const endResize = () => {
    resizeStart.current = null;
    setResizing(false);
  };

  if (hidden || !open) return null;

  const meta = view === 'launcher' ? null : workbenchViewMeta(view);
  const showTitle = view === 'tasks' ? 'Background Tasks' : (meta?.label ?? 'Workbench');

  return (
    <aside
      aria-label="Workbench"
      className="relative hidden h-full shrink-0 flex-col overflow-hidden bg-[#090A0A] md:flex"
      style={{ width }}
    >
      {/* Hairline separator instead of a full border + panel background: a short
          line, centred on the panel's left edge, reads as "another surface"
          without tinting the chat behind it. */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-0 top-1/2 z-10 h-1/2 w-px -translate-y-1/2 bg-border/50"
      />
      {/* Resize the dock from its left edge. */}
      <div
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        aria-label="Resize workbench"
        title="Drag to resize"
        className={cn(
          'absolute inset-y-0 left-0 z-20 w-1.5 cursor-ew-resize touch-none',
          resizing && 'bg-primary/30',
        )}
      />

      <header className="flex h-9 shrink-0 items-center gap-1 border-b border-border/10 bg-[#090A0A] px-2">
        {view !== 'launcher' ? (
          <button
            type="button"
            onClick={back}
            aria-label="Back to workbench menu"
            title="Back"
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
          >
            <ArrowLeft size={13} />
          </button>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold text-foreground">
          {showTitle}
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close workbench"
          title="Close"
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
        >
          <X size={13} />
        </button>
      </header>

      <div className="min-h-0 flex-1 bg-[#090A0A]">
        {view === 'launcher' ? (
          <WorkbenchLauncher
            tasks={tasks}
            onOpenView={openView}
            onOpenConversation={onOpenConversation}
          />
        ) : view === 'tasks' ? (
          <BackgroundTasksPanel tasks={tasks} onOpenConversation={onOpenConversation} />
        ) : (
          (() => {
            const Panel = CONTENT[view];
            return Panel ? <Panel onOpenConversation={onOpenConversation} /> : null;
          })()
        )}
      </div>
    </aside>
  );
}
