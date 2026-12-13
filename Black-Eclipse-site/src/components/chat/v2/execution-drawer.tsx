'use client';

/**
 * Zone 1 of the Unified Turn Anatomy: Live Execution Pill & Collapsible Drawer.
 *
 * Consolidates tool runs, retrieval steps, and agent progress into ONE calm,
 * compact pill that stays collapsed by default once complete — keeping the
 * assistant's direct answer front and center.
 */

import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Check, Loader2, AlertTriangle } from '@/lib/icons';
import { cn } from '@/lib/utils';

export interface ExecutionStep {
  id: string;
  label: string;
  status: 'running' | 'completed' | 'failed';
  detail?: string;
  durationMs?: number;
}

export function ExecutionDrawer({
  steps,
  streaming,
  className,
}: {
  steps: ExecutionStep[];
  streaming?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  if (steps.length === 0) return null;

  const running = steps.filter((s) => s.status === 'running');
  const failed = steps.filter((s) => s.status === 'failed');
  const totalMs = steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);

  const summary =
    running.length > 0
      ? running[running.length - 1].label
      : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}${
          failed.length > 0 ? ` · ${failed.length} failed` : ''
        }${totalMs > 0 ? ` · ${(totalMs / 1000).toFixed(1)}s` : ''}`;

  return (
    <div className={cn('w-full', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="glass-card-subtle inline-flex max-w-full items-center gap-2 rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
        aria-expanded={open}
      >
        {streaming || running.length > 0 ? (
          <Loader2 size={12} className="shrink-0 animate-spin text-primary" />
        ) : failed.length > 0 ? (
          <AlertTriangle size={12} className="shrink-0 text-amber-400" />
        ) : (
          <Check size={12} className="shrink-0 text-emerald-400" />
        )}
        <span className="truncate font-medium">{summary}</span>
        {open ? (
          <ChevronDown size={12} className="shrink-0 opacity-60" />
        ) : (
          <ChevronRight size={12} className="shrink-0 opacity-60" />
        )}
      </button>

      {open && (
        <div className="glass-card-subtle mt-2 flex flex-col gap-1.5 rounded-xl p-2.5 text-xs">
          {steps.map((step) => (
            <div key={step.id} className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {step.status === 'running' ? (
                  <Loader2 size={11} className="shrink-0 animate-spin text-primary" />
                ) : step.status === 'failed' ? (
                  <AlertTriangle size={11} className="shrink-0 text-amber-400" />
                ) : (
                  <Check size={11} className="shrink-0 text-emerald-400" />
                )}
                <span className="truncate text-foreground/90">{step.label}</span>
                {step.detail && (
                  <span className="truncate text-muted-foreground/70">{step.detail}</span>
                )}
              </div>
              {step.durationMs != null && (
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground/60">
                  {step.durationMs}ms
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
