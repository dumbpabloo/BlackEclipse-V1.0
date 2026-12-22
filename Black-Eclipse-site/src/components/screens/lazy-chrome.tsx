'use client';

// Closed-by-default shell chrome, split out of `stock-chat.tsx` so the page
// stays under its size ratchet and each module loads only when it is needed:
// the terminal (xterm), the Bots scheduler, the floating assistant, and the
// decorative WebGL Aurora (which mounts right away, no startup delay).

import dynamic from '@/lib/compat/next-dynamic';

export const TerminalDock = dynamic(
  () => import('@/components/terminal/terminal-dock').then((m) => m.TerminalDock),
  { ssr: false },
);
export const BotSchedulerDock = dynamic(
  () => import('@/components/bots/scheduler-dock').then((m) => m.BotSchedulerDock),
  { ssr: false },
);
export const ChatDock = dynamic(
  () => import('@/components/chat/chat-dock').then((m) => m.ChatDock),
  { ssr: false },
);
export const WorkbenchSidebar = dynamic(
  () => import('@/components/workbench/workbench-sidebar').then((m) => m.WorkbenchSidebar),
  { ssr: false },
);

const AuroraGlow = dynamic(
  () => import('@/components/layout/aurora-glow').then((m) => m.AuroraGlow),
  { ssr: false },
);

/** The Aurora shader engine mounts immediately — no artificial delay. */
export function DeferredAurora({ className }: { className?: string }) {
  return <AuroraGlow className={className} />;
}
