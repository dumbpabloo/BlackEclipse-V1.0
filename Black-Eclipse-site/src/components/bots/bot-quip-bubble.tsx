'use client';

// ── BotQuipBubble ────────────────────────────────────────────────────────────
// Lightweight frosted-glass floating speech bubble shown near a bot's avatar
// on poke, dizzy, double-click emote, emoji reaction, or optional idle chatter.
// Pure instant client rendering — zero LLM calls.

import { cn } from '@/lib/utils';

export interface BotQuipBubbleProps {
  text: string | null;
  accentColor?: string;
  className?: string;
  placement?: 'right' | 'top';
}

export function BotQuipBubble({
  text,
  accentColor,
  className,
  placement = 'top',
}: BotQuipBubbleProps) {
  if (!text) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      style={accentColor ? { borderColor: `${accentColor}55` } : undefined}
      className={cn(
        'pointer-events-none z-20 max-w-[220px] rounded-xl border border-white/15 bg-background/85 px-2.5 py-1.5 text-[11px] font-medium leading-snug text-foreground shadow-lg backdrop-blur-md transition-all duration-200',
        placement === 'top'
          ? 'absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-normal text-center'
          : 'absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-normal',
        className,
      )}
    >
      {text}
    </div>
  );
}
