'use client';

/**
 * Ownership handoff pill for the shared Preview Browser (`human` <-> `agent`).
 */

import React from 'react';
import { cn } from '@/lib/utils';

export type BrowserOwner = 'unclaimed' | 'agent' | 'human';

export function BrowserControlPill({
  owner,
  onTakeControl,
  onReturnToAgent,
  className,
}: {
  owner: BrowserOwner;
  onTakeControl: () => void;
  onReturnToAgent: () => void;
  className?: string;
}) {
  const isHuman = owner === 'human';

  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[11px] backdrop-blur-md',
        className,
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          owner === 'agent' ? 'bg-primary' : owner === 'human' ? 'bg-amber-400' : 'bg-zinc-500',
        )}
      />
      <span className="text-foreground/85">
        {owner === 'agent' ? 'Agent controlling' : owner === 'human' ? 'You have control' : 'Idle'}
      </span>
      {isHuman ? (
        <button
          type="button"
          onClick={onReturnToAgent}
          className="rounded-full border border-primary/40 bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/25 cursor-pointer"
        >
          Return to agent
        </button>
      ) : (
        <button
          type="button"
          onClick={onTakeControl}
          className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-foreground/90 hover:bg-white/10 cursor-pointer"
        >
          Take control
        </button>
      )}
    </div>
  );
}
