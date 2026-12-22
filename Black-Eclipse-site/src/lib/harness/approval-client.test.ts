import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  postApprovalDecision,
  postClarificationAnswer,
  requestRunResume,
} from './approval-client';

describe('approval client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts a decision and surfaces the durable resume hint', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ success: true, resumeRequired: true, runId: 'run_1', checkpointId: 'cp_1' }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await postApprovalDecision('appr_1', true, true);
    expect(result).toEqual({
      resumeRequired: true,
      runId: 'run_1',
      checkpointId: 'cp_1',
      runStatus: undefined,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/harness/mcp/approvals/appr_1/decide');
    expect(JSON.parse(String(init.body))).toEqual({ approve: true, remember: true });
  });

  it('posts a clarification answer and defaults resumeRequired to false', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await postClarificationAnswer('clar_1', 'EU');
    expect(result.resumeRequired).toBe(false);
    expect(result.runId).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/harness/mcp/approvals/clar_1/answer');
    expect(JSON.parse(String(init.body))).toEqual({ answer: 'EU' });
  });

  it('dispatches the resume event with the run id', () => {
    if (typeof window === 'undefined') return;
    const seen: unknown[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent).detail);
    window.addEventListener('be:resume-run', listener);
    requestRunResume('run_7', 'chat_1');
    window.removeEventListener('be:resume-run', listener);
    expect(seen).toEqual([{ runId: 'run_7', chatId: 'chat_1' }]);
  });
});
