import { describe, expect, it, vi, beforeEach } from 'vitest';

const chatMock = vi.fn();

vi.mock('./registry', () => ({
  ChatRequestError: class ChatRequestError extends Error {
    code?: string;
  },
  getAgentProvider: () => ({ chat: chatMock }),
  rememberActiveRun: vi.fn(),
  forgetActiveRun: vi.fn(),
  loadActiveRun: vi.fn(() => null),
  getRunSnapshot: vi.fn(async () => null),
  recoverRun: vi.fn(async () => ''),
  attachRunStream: vi.fn(async () => ''),
}));

vi.mock('@/lib/notifications/store', () => ({
  useNotificationsStore: { getState: () => ({ activeTab: 'chat' }) },
}));
vi.mock('@/lib/notifications/focus', () => ({ isViewerFocused: () => true }));

import { runManager } from './run-manager';
import { attachRunStream, getRunSnapshot, loadActiveRun } from './registry';
import type { HarnessUiEvent } from './events';

function args(chatId: string) {
  return {
    chatId,
    history: [] as { role: 'user' | 'assistant'; content: string }[],
    userText: 'hello',
    model: 'test-model',
  };
}

describe('conversation-scoped run manager', () => {
  beforeEach(() => {
    chatMock.mockReset();
  });

  it('runs two conversations concurrently without either cancelling the other', async () => {
    chatMock.mockImplementation(async (
      _messages: unknown,
      _tools: unknown,
      options: { chatId?: string; onRunId: (id: string) => void },
    ) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      options.onRunId(`run_${options.chatId}`);
      return `reply:${options.chatId}`;
    });

    const [a, b] = await Promise.all([
      runManager.start(args('chat_a')),
      runManager.start(args('chat_b')),
    ]);

    expect(chatMock).toHaveBeenCalledTimes(2);
    expect(a.status).toBe('completed');
    expect(b.status).toBe('completed');
    expect(a.finalText).toBe('reply:chat_a');
    expect(b.finalText).toBe('reply:chat_b');
  });

  it('refuses a duplicate run for the SAME conversation', async () => {
    chatMock.mockImplementation(
      async () => new Promise((resolve) => setTimeout(() => resolve('ok'), 5)),
    );

    const first = runManager.start(args('chat_same'));
    const second = runManager.start(args('chat_same'));
    const [one, two] = await Promise.all([first, second]);

    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(one).toBe(two);
  });

  it('forwards a resume run id to the provider so Retry continues the run', async () => {
    chatMock.mockImplementation(async () => 'continued');

    const turn = await runManager.start({ ...args('chat_resume'), resumeRunId: 'run_existing' });

    expect(turn.status).toBe('completed');
    const options = chatMock.mock.calls[0][2] as { resumeRunId?: string };
    expect(options.resumeRunId).toBe('run_existing');
  });

  it('reports both live conversations for the sidebar', async () => {
    const releases: Array<() => void> = [];
    chatMock.mockImplementation(
      async () => new Promise<string>((resolve) => {
        releases.push(() => resolve('done'));
      }),
    );

    const a = runManager.start(args('chat_live_a'));
    const b = runManager.start(args('chat_live_b'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runManager.getActiveKey().split('|').sort()).toEqual(['chat_live_a', 'chat_live_b']);

    expect(releases).toHaveLength(2);
    releases.forEach((release) => release());
    await Promise.all([a, b]);
    expect(runManager.getActiveKey()).toBe('');
  });

  it('separates narration from consecutive model steps instead of welding sentences', async () => {
    chatMock.mockImplementation(async (
      _messages: unknown,
      _tools: unknown,
      options: { onEvent?: (event: unknown) => void },
    ) => {
      options.onEvent?.({ kind: 'delta', text: 'First I check the registry.' });
      options.onEvent?.({
        kind: 'activity_start',
        item: {
          id: 'call_1',
          kind: 'tool',
          name: 'workspace_search',
          label: 'Searching the project',
          status: 'running',
        },
      });
      options.onEvent?.({ kind: 'status', status: 'planning' });
      options.onEvent?.({ kind: 'delta', text: 'Next I build the benchmark.' });
      return 'first I check the registry.\n\nNext I build the benchmark.';
    });

    const turn = await runManager.start(args('chat_step_break'));
    // Asserted against the streamed text, not `finalText`: the bug was in the
    // live transcript, which is what a user stares at during a long run.
    expect(turn.text).toContain('registry.\n\nNext I build');
    expect(turn.text).not.toContain('registry.Next');
  });

  it('does not insert a paragraph break inside one continuous model step', async () => {
    chatMock.mockImplementation(async (
      _messages: unknown,
      _tools: unknown,
      options: { onEvent?: (event: unknown) => void },
    ) => {
      options.onEvent?.({ kind: 'delta', text: 'Prices ' });
      options.onEvent?.({ kind: 'delta', text: 'rose.' });
      return 'Prices rose.';
    });

    const turn = await runManager.start(args('chat_step_continuous'));
    expect(turn.text).toBe('Prices rose.');
  });

  it('shows a waiting notice until the next content frame arrives', async () => {
    let finish: (() => void) | undefined;
    chatMock.mockImplementation(async (_messages, _tools, options: {
      onEvent?: (event: { kind: string; text?: string }) => void;
    }) => {
      options.onEvent?.({ kind: 'notice', text: 'Waiting for provider capacity…' });
      await new Promise<void>((resolve) => { finish = resolve; });
      options.onEvent?.({ kind: 'delta', text: 'answer' });
      return 'answer';
    });

    const pending = runManager.start(args('chat_notice'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runManager.get('chat_notice').turn.statusNote).toBe('Waiting for provider capacity…');

    finish?.();
    await pending;
    // New content clears the wait note; the terminal frame clears any leftover.
    expect(runManager.get('chat_notice').turn.statusNote).toBeUndefined();
    expect(runManager.get('chat_notice').turn.status).toBe('completed');
  });

  it('clears a stale wait notice when a tool starts and marks the turn tool_running', async () => {
    let finish: (() => void) | undefined;
    chatMock.mockImplementation(async (_messages, _tools, options: {
      onEvent?: (event: { kind: string; text?: string; status?: string; item?: Record<string, unknown> }) => void;
    }) => {
      options.onEvent?.({ kind: 'status', status: 'planning' });
      options.onEvent?.({ kind: 'notice', text: 'Model request timed out — retrying…' });
      await new Promise<void>((resolve) => { finish = resolve; });
      options.onEvent?.({
        kind: 'activity_start',
        item: { id: 'call_1', kind: 'tool', name: 'finance_calc', label: 'Calculating', status: 'running' },
      });
      return 'done';
    });
    const pending = runManager.start(args('chat_notice_tool'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runManager.get('chat_notice_tool').turn.statusNote).toContain('timed out');
    finish?.();
    const turn = await pending;
    expect(turn.status).toBe('completed');
    expect(turn.statusNote).toBeUndefined();
  });

  it('streams out-of-band Intelligent UI tool calls and activities onto the turn', async () => {
    chatMock.mockImplementation(async (
      _messages: unknown,
      _tools: unknown,
      options: { onEvent?: (event: unknown) => void },
    ) => {
      const onEvent = options.onEvent;
      onEvent?.({ kind: 'ui_tool_call_start', toolCallId: 'tc_ui', name: 'show_chart' });
      onEvent?.({ kind: 'ui_tool_call_args', toolCallId: 'tc_ui', delta: '{"title":"AAPL","series":' });
      onEvent?.({ kind: 'ui_tool_call_args', toolCallId: 'tc_ui', delta: '[{"name":"AAPL","data":[1,2]}]}' });
      onEvent?.({ kind: 'ui_tool_call_end', toolCallId: 'tc_ui', name: 'show_chart' });
      onEvent?.({
        kind: 'ui_tool_call_result',
        toolCallId: 'tc_ui',
        name: 'show_chart',
        status: 'completed',
        result: { ok: true },
      });
      onEvent?.({
        kind: 'ui_activity_snapshot',
        activityId: 'act_1',
        activityType: 'dashboard',
        content: { title: 'Overview' },
      });
      onEvent?.({ kind: 'ui_suggestions', suggestions: ['Compare vs MSFT'] });
      return 'Here is the chart.';
    });

    const turn = await runManager.start(args('chat_ui_events'));

    expect(turn.uiToolCalls).toHaveLength(1);
    expect(turn.uiToolCalls?.[0]).toMatchObject({
      toolCallId: 'tc_ui',
      name: 'show_chart',
      status: 'complete',
    });
    expect(turn.uiToolCalls?.[0]?.rawArgs).toBe('{"title":"AAPL","series":[{"name":"AAPL","data":[1,2]}]}');
    expect(turn.uiActivities).toEqual([
      { activityId: 'act_1', activityType: 'dashboard', content: { title: 'Overview' } },
    ]);
    expect(turn.uiSuggestions).toEqual(['Compare vs MSFT']);
  });

  it('drops a transient error once the authoritative final says the run completed', async () => {
    chatMock.mockImplementation(async (_messages, _tools, options: {
      onEvent?: (event: unknown) => void;
    }) => {
      // The stream's synthetic closing frame can race the authoritative final.
      options.onEvent?.({ kind: 'error', message: 'Run stream ended without a terminal event.', code: 'INCOMPLETE_STREAM' });
      options.onEvent?.({ kind: 'final', status: 'completed', output: 'the answer', runId: 'run_1' });
      return 'the answer';
    });

    const turn = await runManager.start(args('chat_stale_error'));

    expect(turn.status).toBe('completed');
    expect(turn.error).toBeUndefined();
    expect(turn.finalText).toBe('the answer');
  });

  it('reattach settles a failed run into the transcript sink instead of spinning', async () => {
    vi.mocked(loadActiveRun).mockReturnValueOnce({ runId: 'run_failed_restart', chatId: 'chat_reattach_fail', at: Date.now() });
    vi.mocked(getRunSnapshot).mockResolvedValueOnce({
      status: 'failed',
      error: { code: 'RUN_ORPHANED', message: 'the runtime restarted while this run was in flight' },
    });
    const onTurn = vi.fn();

    runManager.reattach('chat_reattach_fail', onTurn);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onTurn).toHaveBeenCalled();
    const last = onTurn.mock.calls.at(-1)?.[0] as { status: string; error?: { code?: string } };
    expect(last.status).toBe('error');
    expect(last.error?.code).toBe('RUN_ORPHANED');
    expect(runManager.get('chat_reattach_fail').active).toBe(false);
  });

  it('keeps the persisted narration when reattaching to a live run', async () => {
    vi.mocked(loadActiveRun).mockReturnValueOnce({ runId: 'run_live_seed', chatId: 'chat_reattach_seed', at: Date.now() });
    vi.mocked(getRunSnapshot).mockResolvedValueOnce({ status: 'running' });
    vi.mocked(attachRunStream).mockImplementationOnce(
      async (_runId: string, options?: { onEvent?: (event: HarnessUiEvent) => void }) => {
        options?.onEvent?.({ kind: 'delta', text: 'Next I check the preview.' });
        return 'Next I check the preview.';
      },
    );
    const onTurn = vi.fn();

    runManager.reattach('chat_reattach_seed', onTurn, (runId) =>
      runId === 'run_live_seed' ? "I'll inspect the current session first." : undefined,
    );

    const first = onTurn.mock.calls[0]?.[0] as { text: string };
    expect(first.text).toBe("I'll inspect the current session first.");

    await new Promise((resolve) => setTimeout(resolve, 0));
    const last = onTurn.mock.calls.at(-1)?.[0] as { text: string };
    expect(last.text).toContain("I'll inspect the current session first.");
    expect(last.text).toContain('Next I check the preview.');
  });

  it('cancel on a reattached live run stops immediately even if the runtime ignores it', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(loadActiveRun).mockReturnValueOnce({ runId: 'run_live_reattach', chatId: 'chat_reattach_cancel', at: Date.now() });
    vi.mocked(getRunSnapshot).mockResolvedValueOnce({ status: 'running' });
    vi.mocked(attachRunStream).mockImplementationOnce(
      (_runId: string, options?: { signal?: AbortSignal }) =>
        new Promise<string>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );

    runManager.reattach('chat_reattach_cancel', vi.fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runManager.get('chat_reattach_cancel').active).toBe(true);

    runManager.cancel('chat_reattach_cancel');

    expect(runManager.get('chat_reattach_cancel').active).toBe(false);
    expect(runManager.get('chat_reattach_cancel').turn.status).toBe('cancelled');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/harness/runs/run_live_reattach/cancel',
      expect.objectContaining({ method: 'POST' }),
    );
    vi.unstubAllGlobals();
  });

  it('subscribeChat only notifies listeners for the streaming conversation', async () => {
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = runManager.subscribeChat('chat_iso_a', listenerA);
    const unsubB = runManager.subscribeChat('chat_iso_b', listenerB);

    chatMock.mockImplementation(async (
      _messages: unknown,
      _tools: unknown,
      options: { onEvent?: (event: unknown) => void },
    ) => {
      options.onEvent?.({ kind: 'delta', text: 'hello' });
      options.onEvent?.({ kind: 'delta', text: ' world' });
      return 'hello world';
    });

    await runManager.start(args('chat_iso_a'));
    unsubA();
    unsubB();

    expect(listenerA).toHaveBeenCalled();
    expect(listenerB).not.toHaveBeenCalled();
  });
});
