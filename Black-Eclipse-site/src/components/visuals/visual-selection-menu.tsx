'use client';

/**
 * Floating Quote / Ask menu anchored to text selected inside a visual iframe.
 */

import React from 'react';
import { MessageSquare } from '@/lib/icons';

export function VisualSelectionMenu({
  text,
  rect,
  onQuote,
  onDismiss,
}: {
  text: string;
  rect: { left: number; top: number; bottom: number } | null;
  onQuote: (text: string) => void;
  onDismiss: () => void;
}) {
  if (!text.trim() || !rect) return null;

  return (
    <div
      role="menu"
      aria-label="Visual selection actions"
      className="glass-card absolute z-20 flex items-center gap-1 rounded-lg border border-primary/30 px-2 py-1 shadow-lg"
      style={{
        left: Math.max(8, Math.min(rect.left, 420)),
        top: Math.max(8, rect.bottom + 6),
      }}
    >
      <button
        type="button"
        onClick={() => {
          onQuote(text);
          onDismiss();
        }}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15 cursor-pointer"
      >
        <MessageSquare size={11} />
        <span>Quote in chat</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
        aria-label="Dismiss selection menu"
      >
        ×
      </button>
    </div>
  );
}
