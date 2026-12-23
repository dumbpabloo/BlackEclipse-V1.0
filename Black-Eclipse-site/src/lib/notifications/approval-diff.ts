// Pure selection for pending MCP approvals/clarifications. The watcher polls the
// durable approval list, so a card that was pending when the app/runtime
// restarted still surfaces in the notification center.

export interface PendingApprovalRow {
  id: string;
  kind?: string | null;
  tool?: string | null;
  eclipseTool?: string | null;
  actionSummary?: string | null;
  requestedByRunId?: string | null;
  status?: string | null;
}

export interface ApprovalNotification {
  /** Stable notification id, deduped against the persisted ledger. */
  id: string;
  title: string;
  body: string;
  runId?: string;
}

export const APPROVAL_NOTIFICATION_PREFIX = 'approval:';

export function approvalNotificationId(approvalId: string): string {
  return `${APPROVAL_NOTIFICATION_PREFIX}${approvalId}`;
}

/** Rows that are pending and have not been announced yet. */
export function selectApprovalNotifications(
  rows: PendingApprovalRow[],
  notifiedIds: ReadonlySet<string>,
): ApprovalNotification[] {
  const out: ApprovalNotification[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    if (row.status && row.status !== 'pending') continue;
    const id = approvalNotificationId(row.id);
    if (notifiedIds.has(id) || out.some((item) => item.id === id)) continue;
    const clarification = row.kind === 'clarification' || row.tool === 'clarify';
    const label = String(row.eclipseTool || row.tool || 'tool');
    const title = clarification ? 'Eclipse needs your answer' : `Approval needed: ${label}`;
    const summary = String(row.actionSummary || '').trim();
    const body = summary
      ? summary.length > 180 ? `${summary.slice(0, 179)}…` : summary
      : row.requestedByRunId
        ? `Run ${row.requestedByRunId} is waiting for a decision.`
        : 'A paused run is waiting for a decision.';
    out.push({ id, title, body, runId: row.requestedByRunId ?? undefined });
  }
  return out;
}
