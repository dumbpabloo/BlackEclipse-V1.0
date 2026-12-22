import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMessageFeedbackSummary, sendMessageFeedback } from './feedback-browser';

describe('feedback browser client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts the bounded feedback payload to the evolution proxy', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, feedback: { messageId: 'm1' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendMessageFeedback({
      messageId: 'm1',
      rating: 'down',
      runId: 'run_1',
      reason: 'stale source',
      comment: 'quote from last week',
      prompt: 'price?',
      response: 'answer',
    });
    expect(result.feedback).toEqual({ messageId: 'm1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/evolution/feedback');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toMatchObject({
      messageId: 'm1',
      rating: 'down',
      reason: 'stale source',
    });
  });

  it('throws the server error message and can read the summary', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'rating must be up or down' }), { status: 422 })));
    await expect(sendMessageFeedback({ messageId: 'm1', rating: 'down' })).rejects.toThrow('rating must be up or down');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ summary: { total: 2, up: 1, down: 1, byReason: { 'wrong data': 1 }, recentDown: [] } }), { status: 200 })));
    const summary = await getMessageFeedbackSummary();
    expect(summary.total).toBe(2);
    expect(summary.byReason['wrong data']).toBe(1);
  });
});
