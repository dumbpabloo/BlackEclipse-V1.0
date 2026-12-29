import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getResearchStatus,
  pauseResearch,
  resumeResearch,
  listResearchGrants,
  revokeResearchGrant,
  startResearch,
  stopResearch,
} from './research-browser';

function mockFetch(body: unknown = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as Response;
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('research-browser client', () => {
  it('uses the existing /api/autonomy passthrough for status and control', async () => {
    const calls = mockFetch({ active: true, session: { id: 'research_1' }, turns: [], reviews: [] });
    await getResearchStatus('chat/1');
    await pauseResearch('chat_1', 'break');
    await resumeResearch('chat_1');
    await stopResearch('chat_1', 'done');
    expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET /api/autonomy/research/sessions/chat%2F1',
      'POST /api/autonomy/research/sessions/chat_1/pause',
      'POST /api/autonomy/research/sessions/chat_1/resume',
      'POST /api/autonomy/research/sessions/chat_1/stop',
    ]);
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ reason: 'break' });
    expect(JSON.parse(String(calls[3].init?.body))).toEqual({ reason: 'done' });
  });

  it('sends the bounded start payload and surfaces structured route errors', async () => {
    const calls = mockFetch({ success: true, active: true, session: { id: 'r' }, turns: [], reviews: [] });
    await startResearch('chat_1', {
      goal: 'lower loss', budget: { maxWorkTurns: 3 }, workspaceId: 'ws1',
      provider: 'test', model: 'm',
    });
    expect(calls[0].url).toBe('/api/autonomy/research/sessions/chat_1/start');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
      goal: 'lower loss', budget: { maxWorkTurns: 3 }, workspaceId: 'ws1',
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ detail: { code: 'RESEARCH_ALREADY_ACTIVE', message: 'already running' } }),
    } as Response)));
    await expect(startResearch('chat_1', { goal: 'x' })).rejects.toThrow('already running');
  });
});

describe('research grants permissions client', () => {
  it('lists and revokes active research grants through /api/autonomy', async () => {
    const calls = mockFetch({
      grants: [{ id: 'resgrant_1', researchId: 'research_1', sessionId: 'chat_1', status: 'active', uses: 2, tools: ['experiment_run'], goal: 'lower loss' }],
    });
    const listed = await listResearchGrants();
    expect(listed).toHaveLength(1);
    expect(listed[0].goal).toBe('lower loss');
    expect(calls[0].url).toBe('/api/autonomy/research/grants?limit=50');

    await revokeResearchGrant('resgrant_1', 'permissions UI');
    expect(calls[1].url).toBe('/api/autonomy/research/grants/resgrant_1/revoke');
    expect(calls[1].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ reason: 'permissions UI' });
  });
});
