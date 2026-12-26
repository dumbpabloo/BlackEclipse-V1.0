'use client';

/**
 * Scoped Find-in-Thread bar (`Ctrl/Cmd+F`). Searches message prose and
 * lazy-loaded `.html.txt` sidecars from published inline visuals.
 */

import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from '@/lib/icons';
import type { ThreadFindMatch } from '@/lib/chat/thread-find';

export function ThreadFindBar({
  open,
  query,
  matches,
  activeIndex,
  onQueryChange,
  onStep,
  onClose,
}: {
  open: boolean;
  query: string;
  matches: ThreadFindMatch[];
  activeIndex: number;
  onQueryChange: (next: string) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const active = matches[activeIndex];

  return (
    <div
      role="search"
      aria-label="Find in thread"
      className="glass-card z-30 flex items-center gap-2 rounded-xl border border-white/10 px-3 py-1.5 text-xs shadow-lg"
    >
      <Search size={13} className="shrink-0 text-muted-foreground" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          }
        }}
        placeholder="Find in thread & visuals…"
        className="min-w-[180px] flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
      />
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
        {matches.length === 0 ? '0/0' : `${activeIndex + 1}/${matches.length}`}
      </span>
      {active?.source === 'visual' && (
        <span className="hidden shrink-0 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[9px] font-medium text-primary sm:inline">
          Visual
        </span>
      )}
      <button
        type="button"
        onClick={() => onStep(-1)}
        disabled={matches.length === 0}
        className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
        aria-label="Previous match"
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        onClick={() => onStep(1)}
        disabled={matches.length === 0}
        className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
        aria-label="Next match"
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        onClick={onClose}
        className="rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
        aria-label="Close find bar"
      >
        <X size={13} />
      </button>
    </div>
  );
}
