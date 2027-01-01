'use client';

import { PanelRight } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { useWorkspaceStore } from '@/lib/agent-workspace/store';

/** The header control that opens/closes the right sidebar.
 *  Kept in its own tiny module so `TopBar` never drags the heavy
 *  `AgentWorkspace` tree into the initial SPA entry chunk. */
export function AgentWorkspaceToggle({ className }: { className?: string }) {
  const open = useWorkspaceStore((s) => s.open);
  const toggle = useWorkspaceStore((s) => s.toggle);
  const t = useT();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t('workspace.open')}
      aria-pressed={open}
      title={t('workspace.open')}
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors',
        open ? 'bg-white/[0.08] text-primary' : 'text-muted-foreground/70 hover:bg-accent hover:text-foreground',
        className,
      )}
    >
      <PanelRight size={18} />
    </button>
  );
}
