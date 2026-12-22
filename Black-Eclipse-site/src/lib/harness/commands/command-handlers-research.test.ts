import { describe, expect, it, vi } from 'vitest';

import { researchModeHandler } from './command-handlers-research';
import { parseAndBind } from './command-parser';
import { resolveCommand } from './command-registry';
import type { CommandDeps, FrontDoorResult } from './command-router';

interface Route {
  match: (path: string, init?: { method?: string; body?: unknown }) => boolean;
  reply: (path: string, init?: { method?: string; body?: unknown }) => FrontDoorResult;
}

function ok(data: unknown): FrontDoorResult {
  return { ok: true, status: 200, data };
}

function harness(routes: Route[]) {
  const calls: Array<{ path: string; init?: { method?: string; body?: unknown } }> = [];
  const request = vi.fn(async (path: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ path, init });
    const route = routes.find((item) => item.match(path, init));
    if (!route) throw new Error(`unexpected route ${init?.method ?? 'GET'} ${path}`);
    return route.reply(path, init);
  });
  const deps = { frontDoor: { request } } as unknown as CommandDeps;
  return { deps, calls };
}

async function runResearch(text: string, deps: CommandDeps, chatId: string | undefined = 'sess_1') {
  const spec = resolveCommand('research');
  expect(spec).toBeTruthy();
  const parsed = parseAndBind(text, spec ? [spec] : []);
  expect(parsed).toBeTruthy();
  expect(parsed!.args.errors).toEqual([]);
  return researchModeHandler(
    { operator: true, chatId },
    spec!,
    parsed!.args,
    deps,
  );
}

describe('/research', () => {
  it('starts with a quoted goal and bounded budget flags', async () => {
    const { deps, calls } = harness([
      {
        match: (path, init) => path.endsWith('/sess_1/start') && init?.method === 'POST',
        reply: () => ok({ success: true, session: { id: 'research_1', status: 'active' } }),
      },
    ]);
    const out = await runResearch(
      '/research start lower validation loss --turns 6 --reviews 12 --minutes 30 --quiet 2 --workspace ws_1 --reviewer test/strong-model',
      deps,
    );
    expect(out.status).toBe('completed');
    expect(out.markdownText).toContain('Research Mode running');
    expect(out.meta?.researchId).toBe('research_1');
    const start = calls.find((call) => call.path.endsWith('/start'));
    expect(start?.init?.body).toEqual({
      goal: 'lower validation loss',
      budget: { maxWorkTurns: 6, maxReviews: 12, maxWallMinutes: 30, maxQuietWakes: 2 },
      workspaceId: 'ws_1',
      reviewerModel: 'test/strong-model',
    });
  });

  it('reports up to date status with counts, reviewer verdict and grant disclosure', async () => {
    const { deps } = harness([
      {
        match: (path) => path === '/api/autonomy/research/sessions/sess_1',
        reply: () => ok({
          active: true,
          mode: 'on',
          session: {
            id: 'research_1', status: 'active', phase: 'work', goal: 'lower loss',
            workTurns: 2, reviewTurns: 1, quietWakes: 0,
          },
          budgetView: { workTurns: 2, maxWorkTurns: 8, reviewTurns: 1, maxReviews: 4, maxQuietWakes: 3 },
          latestReview: { verdict: 'continue', recommendedMove: 'refine', summary: 'Baseline verified' },
          grant: { status: 'active', uses: 3, tools: ['experiment_run'] },
          turns: [], reviews: [],
        }),
      },
    ]);
    const out = await runResearch('/research status', deps);
    expect(out.status).toBe('completed');
    expect(out.markdownText).toContain('work 2/8');
    expect(out.markdownText).toContain('continue / refine');
    expect(out.markdownText).toContain('Grant: active (uses 3)');
  });

  it('explains flag-off and missing starts instead of failing silently', async () => {
    const { deps } = harness([
      {
        match: (path) => path === '/api/autonomy/research/sessions/sess_1',
        reply: () => ok({ active: false, mode: 'off', session: null, turns: [], reviews: [] }),
      },
    ]);
    const status = await runResearch('/research status', deps);
    expect(status.status).toBe('completed');
    expect(status.markdownText).toContain('HARNESS_RESEARCH_LOOP');

    const missing = await runResearch('/research start', deps);
    expect(missing.status).toBe('invalid');
    expect(missing.error?.code).toBe('MISSING_ARG');
  });

  it('surfaces a disabled start as an actionable invalid result', async () => {
    const { deps } = harness([
      {
        match: (path, init) => path.endsWith('/start') && init?.method === 'POST',
        reply: () => ({
          ok: false, status: 409,
          data: { detail: { code: 'RESEARCH_DISABLED', message: 'Research Mode is disabled (HARNESS_RESEARCH_LOOP=off)' } },
        }),
      },
    ]);
    const out = await runResearch('/research start lower loss', deps);
    expect(out.status).toBe('invalid');
    expect(out.error?.code).toBe('RESEARCH_DISABLED');
    expect(out.error?.message).toContain('HARNESS_RESEARCH_LOOP=on');
  });

  it('pauses, resumes and stops with a persisted reason', async () => {
    const { deps, calls } = harness([
      {
        match: (path, init) => path.endsWith('/pause') && init?.method === 'POST',
        reply: () => ok({ success: true, session: { id: 'research_1', status: 'paused' } }),
      },
      {
        match: (path, init) => path.endsWith('/resume') && init?.method === 'POST',
        reply: () => ok({ success: true, session: { id: 'research_1', status: 'active' } }),
      },
      {
        match: (path, init) => path.endsWith('/stop') && init?.method === 'POST',
        reply: () => ok({ success: true, session: { id: 'research_1', status: 'stopped' } }),
      },
    ]);
    expect((await runResearch('/research pause', deps)).status).toBe('completed');
    expect((await runResearch('/research resume', deps)).status).toBe('completed');
    const stopped = await runResearch('/research stop goal reached', deps);
    expect(stopped.status).toBe('completed');
    expect(stopped.markdownText).toContain('goal reached');
    const stop = calls.find((call) => call.path.endsWith('/stop'));
    expect(stop?.init?.body).toEqual({ reason: 'goal reached' });
  });
});
