'use client';

// Pending MCP approvals for the Bots right rail. One poll drives both the
// attention card and the pulse count so they can never disagree.

import { useCallback, useEffect, useState } from 'react';
import type { MCPApprovalView } from '@/lib/harness/mcp-types';
import {
  postApprovalDecision,
  postClarificationAnswer,
  requestRunResume,
} from '@/lib/harness/approval-client';

const POLL_MS = 20_000;

export interface PendingApprovalsState {
  approvals: MCPApprovalView[];
  error: string | null;
  working: boolean;
  decide: (id: string, approve: boolean) => Promise<void>;
  answer: (id: string, value: string) => Promise<void>;
  reload: () => Promise<void>;
}

export function usePendingApprovals(enabled = true): PendingApprovalsState {
  const [approvals, setApprovals] = useState<MCPApprovalView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const reload = useCallback(async () => {
    try {
      const res = await fetch('/api/harness/mcp/approvals?status=pending', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { approvals?: MCPApprovalView[] };
      if (Array.isArray(body.approvals)) setApprovals(body.approvals);
    } catch {
      /* non-fatal: the next poll retries */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, reload]);

  const decide = useCallback(async (id: string, approve: boolean) => {
    setWorking(true);
    setError(null);
    try {
      const result = await postApprovalDecision(id, approve);
      await reload();
      if (result.resumeRequired && result.runId) requestRunResume(result.runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    } finally {
      setWorking(false);
    }
  }, [reload]);

  const answer = useCallback(async (id: string, value: string) => {
    const text = value.trim();
    if (!text) return;
    setWorking(true);
    setError(null);
    try {
      const result = await postClarificationAnswer(id, text);
      await reload();
      if (result.resumeRequired && result.runId) requestRunResume(result.runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Answer failed');
    } finally {
      setWorking(false);
    }
  }, [reload]);

  return { approvals, error, working, decide, answer, reload };
}
