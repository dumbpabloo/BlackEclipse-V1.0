'use client';

// ── PlanningNote — a live run's interim narration, kept in its place ─────────
// Between tool calls the model narrates what it is about to do. That text is
// progress, not the answer. Rendering it as full-width answer prose made a run
// read like one endless paragraph and buried the real reply. This surface keeps
// it bounded (height + measure), secondary in tone, and collapsible — the final
// answer replaces it, at full prominence, when the turn settles.

import { useState } from 'react';
import { ChevronDown } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { Markdown } from './markdown';
import { PROSE_MEASURE } from './chat-layout';

/** Roughly six lines of 13px prose — enough to follow the plan, not a wall. */
const CLAMP_CHARS = 520;

export function PlanningNote({ content, compact = false }: { content: string; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = content.length > CLAMP_CHARS;

  return (
    <div className={cn(PROSE_MEASURE, compact ? 'mb-1' : 'mb-1.5')}>
      <div className="glass-card-subtle relative w-full overflow-hidden rounded-xl px-3 py-2">
        <div className={cn('relative', collapsible && !expanded && 'max-h-[7.75rem] overflow-hidden')}>
          <Markdown
            content={content}
            compact
            streaming
            muted
            className={compact ? 'text-[12.5px]' : 'text-[13px]'}
          />
          {collapsible && !expanded && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-background via-background/80 to-transparent"
            />
          )}
        </div>
        {collapsible && (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="mt-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground/70 transition-colors hover:bg-accent/50 hover:text-foreground cursor-pointer"
          >
            {expanded ? 'Show less' : 'Show full plan'}
            <ChevronDown
              size={11}
              className={cn('transition-transform', expanded && 'rotate-180')}
            />
          </button>
        )}
      </div>
    </div>
  );
}
