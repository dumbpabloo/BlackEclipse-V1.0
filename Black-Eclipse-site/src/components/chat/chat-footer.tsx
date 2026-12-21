'use client';

// ── ChatFooter — the single footer strip under the composer ──────────────────
// Project (left) and session files (right, only when the chat has files) share
// one row instead of stacking two separate strips. Project keeps its switcher
// popover; SessionBar keeps its inline file list.

import type { SessionController } from '@/lib/chat/use-session';
import { cn } from '@/lib/utils';
import { ProjectChip } from './project-chip';
import { SessionBar } from './session-bar';

export function ChatFooter({
  session,
  chatId,
  className,
}: {
  session: SessionController;
  chatId?: string;
  className?: string;
}) {
  return (
    <div className={cn('mt-1.5 flex min-w-0 items-start gap-2', className)}>
      <ProjectChip chatId={chatId} />
      <SessionBar session={session} showPath={false} className="shrink-0" />
    </div>
  );
}

export default ChatFooter;
