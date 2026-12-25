'use client';

// ── Bot rail attention ───────────────────────────────────────────────────────
// The only pinned exception block in the right rail: pending effectful-tool
// approvals / clarifications and bots whose last run failed (or tripped their
// breaker). Inline actions resolve them without leaving the rail.

import { useState } from 'react';
import { AlertTriangle, Bell, Loader2 } from '@/lib/icons';
import { formatRelative } from '@/lib/bots/state';
import type { RailFailingBot } from '@/lib/bots/rail';
import type { MCPApprovalView } from '@/lib/harness/mcp-types';
import { Button } from '@/components/ui/button';

export interface BotRailAttentionProps {
  failing: RailFailingBot[];
  approvals: MCPApprovalView[];
  approvalError: string | null;
  working: boolean;
  retryingId: string | null;
  onDecide: (id: string, approve: boolean) => void;
  onAnswer: (id: string, value: string) => void;
  onRetry: (botId: string) => void;
  onOpenBot: (botId: string) => void;
}

export function BotRailAttention({
  failing,
  approvals,
  approvalError,
  working,
  retryingId,
  onDecide,
  onAnswer,
  onRetry,
  onOpenBot,
}: BotRailAttentionProps) {
  const [answers, setAnswers] = useState<Record<string, string>>({});

  if (approvals.length === 0 && failing.length === 0 && !approvalError) return null;

  return (
    <div className="glass-card-subtle rounded-xl p-2.5">
      <div className="divide-y divide-white/[0.07]">
        {approvalError && (
          <p className="pb-2.5 text-[10.5px] text-rose-300">{approvalError}</p>
        )}

        {approvals.map((approval) => {
          const clarification = approval.kind === 'clarification' || approval.tool === 'clarify';
          const label = clarification
            ? 'Clarification waiting'
            : approval.actionSummary || `${approval.tool} approval waiting`;
          const sub = [
            clarification ? 'clarify' : approval.tool,
            approval.expiresAt ? `expires ${formatRelative(approval.expiresAt)}` : null,
          ].filter(Boolean).join(' · ');
          return (
            <div key={approval.id} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2">
                <Bell size={14} className="shrink-0 text-amber-400" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11.5px] font-medium text-foreground">{label}</span>
                  <span className="mt-px block truncate font-mono text-[9.5px] text-muted-foreground">{sub}</span>
                </span>
                {!clarification && (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      className="h-[22px] px-2 text-[10px] text-rose-300 hover:text-rose-200"
                      disabled={working}
                      onClick={() => onDecide(approval.id, false)}
                    >
                      Deny
                    </Button>
                    <Button
                      size="xs"
                      className="h-[22px] px-2 text-[10px]"
                      disabled={working}
                      onClick={() => onDecide(approval.id, true)}
                    >
                      Approve
                    </Button>
                  </span>
                )}
              </div>
              {clarification && (
                <div className="flex items-center gap-1.5 pl-[22px]">
                  <input
                    value={answers[approval.id] ?? ''}
                    onChange={(event) => setAnswers((prev) => ({ ...prev, [approval.id]: event.target.value }))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (answers[approval.id] ?? '').trim()) {
                        onAnswer(approval.id, answers[approval.id]);
                      }
                    }}
                    placeholder="Type an answer…"
                    aria-label="Answer the clarification"
                    className="h-[22px] min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[10px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/50"
                  />
                  <Button
                    size="xs"
                    className="h-[22px] px-2 text-[10px]"
                    disabled={working || !(answers[approval.id] ?? '').trim()}
                    onClick={() => onAnswer(approval.id, answers[approval.id] ?? '')}
                  >
                    Answer
                  </Button>
                </div>
              )}
            </div>
          );
        })}

        {failing.map((row) => (
          <div key={row.bot.id} className="flex items-center gap-2 py-2.5 first:pt-0 last:pb-0">
            <AlertTriangle size={14} className="shrink-0 text-rose-400" />
            <button
              type="button"
              onClick={() => onOpenBot(row.bot.id)}
              className="min-w-0 flex-1 text-left"
              title={row.bot.name}
            >
              <span className="block truncate text-[11.5px] font-medium text-foreground">{row.bot.name}</span>
              <span className="mt-px block truncate font-mono text-[9.5px] text-muted-foreground">
                <span className="text-rose-300">{row.detail}</span>
                {row.at ? ` · ${formatRelative(row.at)}` : ''}
              </span>
            </button>
            <Button
              size="xs"
              variant="outline"
              className="h-[22px] shrink-0 px-2 text-[10px]"
              disabled={retryingId === row.bot.id}
              onClick={() => onRetry(row.bot.id)}
            >
              {retryingId === row.bot.id
                ? <Loader2 size={11} className="animate-spin" />
                : null}
              Retry
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
