import { describe, expect, it } from 'vitest';
import {
  approvalNotificationId,
  selectApprovalNotifications,
  type PendingApprovalRow,
} from './approval-diff';

describe('pending approval notifications', () => {
  const rows: PendingApprovalRow[] = [
    {
      id: 'appr_1',
      kind: 'mcp_tool',
      tool: 'write_thing',
      eclipseTool: 'mcp__fx__write_thing',
      actionSummary: 'Write a record to the fixture server',
      requestedByRunId: 'run_1',
      status: 'pending',
    },
    {
      id: 'clar_1',
      kind: 'clarification',
      tool: 'clarify',
      actionSummary: 'Which market should I use?',
      requestedByRunId: 'run_2',
      status: 'pending',
    },
    { id: 'appr_done', kind: 'mcp_tool', tool: 't', status: 'approved' },
  ];

  it('announces pending approvals and clarifications with stable ids', () => {
    const out = selectApprovalNotifications(rows, new Set());
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      id: approvalNotificationId('appr_1'),
      title: 'Approval needed: mcp__fx__write_thing',
      runId: 'run_1',
    });
    expect(out[1]).toMatchObject({
      id: approvalNotificationId('clar_1'),
      title: 'Eclipse needs your answer',
      body: 'Which market should I use?',
      runId: 'run_2',
    });
    expect(out.some((n) => n.id.includes('appr_done'))).toBe(false);
  });

  it('does not re-announce ids already in the ledger', () => {
    const notified = new Set([approvalNotificationId('appr_1')]);
    const out = selectApprovalNotifications(rows, notified);
    expect(out.map((n) => n.id)).toEqual([approvalNotificationId('clar_1')]);
  });

  it('falls back to a run-based body when no summary exists', () => {
    const out = selectApprovalNotifications(
      [{ id: 'a', kind: 'mcp_tool', tool: 't', requestedByRunId: 'run_9', status: 'pending' }],
      new Set(),
    );
    expect(out[0].body).toBe('Run run_9 is waiting for a decision.');
  });
});
