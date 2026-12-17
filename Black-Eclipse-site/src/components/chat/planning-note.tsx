'use client';

// ── PlanningNote — a live run's interim narration, kept in its place ─────────
// Between tool calls the model narrates what it is about to do. That text is
// progress, not the answer. Rendering it as full-width answer prose (or a
// carded paragraph wall) buried the real reply, so it renders as a quiet
// left-rail list of steps — no background, no card — clamped by step count.
// The final answer replaces it at full prominence when the turn settles.

import { useMemo, useState } from 'react';
import { ChevronDown } from '@/lib/icons';
import { splitTraceSteps } from '@/lib/chat/trace-steps';
import { cn } from '@/lib/utils';
import { Markdown } from './markdown';
import { PROSE_MEASURE } from './chat-layout';

/** Steps visible before the operator asks for the full plan. */
const VISIBLE_STEPS = 4;

export function PlanningNote({
  content,
  compact = false,
  streaming = true,
}: {
  content: string;
  compact?: boolean;
  streaming?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const steps = useMemo(() => splitTraceSteps(content), [content]);
  const hidden = Math.max(0, steps.length - VISIBLE_STEPS);
  const shown = expanded ? steps : steps.slice(0, VISIBLE_STEPS);

  if (steps.length === 0) return null;

  return (
    <div className={cn(PROSE_MEASURE, compact ? 'mb-1' : 'mb-1.5')}>
      <ol className="ml-px space-y-2 border-l border-border/50 pl-4">
        {shown.map((step, i) => {
          const latest = i === steps.length - 1;
          return (
            <li key={i} className="relative">
              <span
                aria-hidden
                className="absolute -left-[20px] top-[0.62em] h-px w-2 bg-border/70"
              />
              <Markdown
                content={step}
                compact
                streaming={streaming}
                muted
                className={cn(
                  latest ? 'text-foreground/90' : 'text-muted-foreground/75',
                  compact ? 'text-[12.5px]' : 'text-[13px]',
                )}
              />
            </li>
          );
        })}
      </ol>
      {(hidden > 0 || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="ml-1 mt-2 inline-flex items-center gap-1 rounded-none bg-transparent p-0 font-mono text-[10.5px] tracking-wide text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 cursor-pointer"
        >
          {expanded ? 'Show less' : `Show full plan · ${steps.length} steps`}
          <ChevronDown
            size={10}
            className={cn('transition-transform', expanded && 'rotate-180')}
          />
        </button>
      )}
    </div>
  );
}
