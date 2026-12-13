'use client';

/**
 * Unified Human-in-the-Loop (HITL) Card.
 *
 * One calm, frosted-glass card for approvals, clarifications, and trade
 * confirmations — driven by `useHumanInTheLoop`'s `respond(value)` callback.
 */

import React from 'react';
import { AlertTriangle, Check, X } from '@/lib/icons';
import type { ToolCallStatus } from '@/lib/ui-runtime';

export interface HitlCardProps {
  title: string;
  description?: string;
  status: ToolCallStatus;
  confirmLabel?: string;
  cancelLabel?: string;
  respond?: (value: { approved: boolean }) => void;
}

export function HitlCard({
  title,
  description,
  status,
  confirmLabel = 'Approve',
  cancelLabel = 'Decline',
  respond,
}: HitlCardProps) {
  const isWaiting = status === 'executing' && typeof respond === 'function';

  return (
    <div className="glass-card-subtle flex flex-col gap-2.5 rounded-xl border border-amber-400/25 p-3.5 text-xs">
      <div className="flex items-start gap-2">
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-foreground">{title}</div>
          {description && (
            <p className="mt-0.5 text-muted-foreground">{description}</p>
          )}
        </div>
      </div>

      {isWaiting ? (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => respond({ approved: true })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 cursor-pointer"
          >
            <Check size={12} />
            <span>{confirmLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => respond({ approved: false })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 font-medium text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
          >
            <X size={12} />
            <span>{cancelLabel}</span>
          </button>
        </div>
      ) : (
        <div className="text-[11px] text-muted-foreground/70">
          {status === 'complete' ? 'Resolved' : 'Preparing request…'}
        </div>
      )}
    </div>
  );
}
