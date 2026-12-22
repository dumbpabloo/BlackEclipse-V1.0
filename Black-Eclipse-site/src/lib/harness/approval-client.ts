// Browser client for the durable approval/clarification decision routes.
//
// The runtime may answer `resumeRequired: true` when the deciding process has
// no live waiter (the app/runtime restarted while the run was paused). The
// caller then dispatches `be:resume-run` with the run id so the chat shell can
// resume from the run's latest checkpoint.

export interface ApprovalDecisionResult {
  resumeRequired: boolean;
  runId?: string;
  checkpointId?: string;
  runStatus?: string;
}

async function postJson(path: string, body: Record<string, unknown>): Promise<ApprovalDecisionResult> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    resumeRequired?: unknown;
    runId?: unknown;
    checkpointId?: unknown;
    runStatus?: unknown;
    error?: string;
    detail?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || data.detail || `request failed (${res.status})`);
  }
  return {
    resumeRequired: data.resumeRequired === true,
    runId: typeof data.runId === 'string' ? data.runId : undefined,
    checkpointId: typeof data.checkpointId === 'string' ? data.checkpointId : undefined,
    runStatus: typeof data.runStatus === 'string' ? data.runStatus : undefined,
  };
}

export function postApprovalDecision(
  approvalId: string,
  approve: boolean,
  remember = false,
): Promise<ApprovalDecisionResult> {
  return postJson(`/api/harness/mcp/approvals/${encodeURIComponent(approvalId)}/decide`, {
    approve,
    remember: approve && remember,
  });
}

export function postClarificationAnswer(
  clarificationId: string,
  answer: string,
): Promise<ApprovalDecisionResult> {
  return postJson(`/api/harness/mcp/approvals/${encodeURIComponent(clarificationId)}/answer`, {
    answer,
  });
}

/** Ask the chat shell to resume an interrupted run from its latest checkpoint. */
export function requestRunResume(runId: string, chatId?: string): void {
  if (typeof window === 'undefined' || !runId) return;
  window.dispatchEvent(
    new CustomEvent('be:resume-run', { detail: { runId, ...(chatId ? { chatId } : {}) } }),
  );
}
