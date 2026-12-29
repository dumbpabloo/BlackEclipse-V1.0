'use client';

// ── Standing permissions ("always allow") + active Research Mode grants ───────
// The revocable counterpart to the single-use approval. Every grant here is one
// program/tool in one workspace: matching a command stops the approval prompt,
// but a denied/destructive command is still refused. Revoking is immediate and
// idempotent. Nothing is granted except through an explicit "Always allow"
// choice on a real pending approval — this panel only lists and revokes.
// Research Mode grants are session-scoped experiment permissions; revoking one
// stops that research session and cancels its queued turns.

import { useCallback, useEffect, useState } from 'react';
import { Shield, Trash2, Loader2 } from '@/lib/icons';
import { useT } from '@/lib/i18n/use-t';
import { listStandingGrants, revokeStandingGrant, type StandingGrant } from '@/lib/harness/clients/grants-browser';
import {
  listResearchGrants,
  revokeResearchGrant,
  type ResearchGrantRow,
} from '@/lib/harness/clients/research-browser';
import { notifyResearchChanged } from '@/lib/harness/research-events';

function kindLabel(kind: string): string {
  if (kind === 'command') return 'Command';
  if (kind === 'mcp_tool') return 'MCP tool';
  if (kind === 'git_operation') return 'Git';
  return kind;
}

function fmtExpiry(value?: string | null): string {
  if (!value) return 'no expiry';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function StandingGrantsPanel() {
  const t = useT();
  const [grants, setGrants] = useState<StandingGrant[]>([]);
  const [researchGrants, setResearchGrants] = useState<ResearchGrantRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [standing, research] = await Promise.all([
        listStandingGrants(),
        listResearchGrants().catch(() => []),
      ]);
      setGrants(standing);
      setResearchGrants(research);
      setError(null);
    } catch {
      setError(t('code.approvals.loadFailed'));
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const revoke = async (id: string) => {
    setBusyId(id);
    try {
      await revokeStandingGrant(id);
      setGrants((prev) => prev.filter((g) => g.id !== id));
    } catch {
      setError(t('code.approvals.loadFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const revokeResearch = async (id: string) => {
    setBusyId(id);
    try {
      await revokeResearchGrant(id);
      notifyResearchChanged();
      await load();
    } catch {
      setError(t('code.approvals.loadFailed'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="glass-card rounded-xl border border-border/40 p-3 text-[12px]">
      <div className="mb-1 flex items-center gap-2">
        <Shield className="h-3.5 w-3.5 text-primary" />
        <span className="font-medium text-foreground">Always-allowed permissions</span>
      </div>
      <p className="mb-2 text-[10px] leading-relaxed text-muted-foreground">
        A grant stops Eclipse asking again for the same program or tool in this
        workspace. Destructive commands are still refused. Revoke anytime.
      </p>
      {error && <div className="mb-2 text-[11px] text-rose-300">{error}</div>}
      {grants.length === 0 ? (
        <div className="text-muted-foreground/70">No standing permissions.</div>
      ) : (
        <ul className="space-y-1.5">
          {grants.map((g) => (
            <li key={g.id} className="flex items-center gap-2">
              <span className="rounded-md border border-border/40 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                {kindLabel(g.kind)}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-foreground">{g.pattern}</span>
              {g.risk && <span className="text-[10px] text-muted-foreground">{g.risk} risk</span>}
              <button
                type="button"
                onClick={() => void revoke(g.id)}
                disabled={busyId === g.id}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/10 disabled:opacity-50"
              >
                {busyId === g.id ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 border-t border-border/30 pt-2">
        <div className="mb-1 flex items-center gap-2">
          <Shield className="h-3.5 w-3.5 text-primary" />
          <span className="font-medium text-foreground">Active Research Mode grants</span>
        </div>
        <p className="mb-2 text-[10px] leading-relaxed text-muted-foreground">
          Scoped experiment permissions for an autonomous research session.
          Revoking stops that session, revokes the grant and cancels queued turns.
        </p>
        {researchGrants.length === 0 ? (
          <div className="text-muted-foreground/70">No active research grants.</div>
        ) : (
          <ul className="space-y-1.5">
            {researchGrants.map((g) => (
              <li key={g.id} className="flex items-center gap-2">
                <span className="rounded-md border border-border/40 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                  research
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground" title={g.goal || g.sessionId}>
                  {g.goal || g.sessionId}
                </span>
                <span
                  className="text-[10px] text-muted-foreground"
                  title={`tools: ${(g.tools ?? []).join(', ')} · expires ${g.expiresAt ?? '—'}`}
                >
                  {(g.tools ?? []).length} tools · uses {g.uses ?? 0} · {fmtExpiry(g.expiresAt)}
                </span>
                <button
                  type="button"
                  onClick={() => void revokeResearch(g.id)}
                  disabled={busyId === g.id}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-500/30 px-2 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/10 disabled:opacity-50"
                >
                  {busyId === g.id ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
