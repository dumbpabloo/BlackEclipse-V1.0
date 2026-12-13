'use client';

// ── TopBar — the PHONE control strip (2026-12-12) ───────────────────────────
// The desktop header is gone: the centered ⌘K search bar, the price ribbon, the
// terminal toggle and the notification bell were removed so the chat surface
// runs full-bleed under the title bar. The bell now lives in the desktop title
// bar, immediately right of the update button (see `desktop-tab-bar.tsx`).
//
// What survives here exists only below `md`, where there is no title bar and the
// sidebar drawer needs an opener — the menu button and the Agent Workspace
// bottom-sheet toggle. Every desktop-only control that used to sit beside them
// has been retired rather than hidden, so the strip collapses to nothing at
// `md` and above.

import { Menu } from '@/lib/icons';
import { useT } from '@/lib/i18n';
import { AgentWorkspaceToggle } from '@/components/agent-workspace/workspace';

interface TopBarProps {
  onToggleMenu?: () => void;
  /** Focus mode / immersive surfaces — unmount the strip entirely. */
  hidden?: boolean;
}

export function TopBar({ onToggleMenu, hidden = false }: TopBarProps) {
  const t = useT();

  if (hidden) return null;

  return (
    <div className="md:hidden w-full h-12 flex items-center justify-between px-3 gap-2 shrink-0">
      <div className="flex items-center gap-2 shrink-0">
        {onToggleMenu && (
          <button
            onClick={onToggleMenu}
            aria-label={t('a11y.openMenu')}
            className="p-1.5 text-muted-foreground hover:text-foreground rounded-xl hover:bg-accent cursor-pointer transition-colors"
          >
            <Menu size={20} />
          </button>
        )}
      </div>
      <AgentWorkspaceToggle />
    </div>
  );
}
