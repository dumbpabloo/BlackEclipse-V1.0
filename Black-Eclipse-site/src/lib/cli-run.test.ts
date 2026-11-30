import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// `black run` is CommonJS because bin/black.js must run without a build step.
// The test loads the same module the CLI loads, so a change cannot pass here
// and fail in the binary.
const requireCjs = createRequire(path.join(process.cwd(), 'scripts', 'lib', 'cli-run.js'));
const cli = requireCjs(path.join(process.cwd(), 'scripts', 'lib', 'cli-run.js')) as {
  EXIT: Record<string, number>;
  parseArgs: (argv: string[]) => Record<string, unknown>;
  createSseParser: (cb: (event: string, data: unknown) => void) => {
    push: (text: string) => void;
    flush: () => void;
  };
  exitForFinal: (final: Record<string, unknown>) => number;
  exitForHttp: (status: number, code?: string) => number;
  streamRun: (
    options: Record<string, unknown>,
    deps?: Record<string, unknown>,
  ) => Promise<{
    exitCode: number;
    final: ({ output?: string; status?: string } & Record<string, unknown>) | null;
    error?: string;
    httpStatus?: number;
    code?: string;
  }>;
  main: (
    argv: string[],
    deps?: Record<string, unknown>,
  ) => Promise<number>;
};

function sse(frames: Array<{ event: string; data: unknown }>): Response {
  const text = frames
    .map((f) => `event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`)
    .join('');
  return new Response(text, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function streamOptions(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    prompt: 'hello',
    server: 'http://127.0.0.1:9',
    timeoutMs: 5000,
    chatId: '',
    agentId: '',
    model: '',
    modelProvider: '',
    ...overrides,
  };
}

function sink(): { write: (chunk: string) => boolean; text: () => string } {
  const chunks: string[] = [];
  return {
    write(chunk: string) {
      chunks.push(String(chunk));
      return true;
    },
    text() {
      return chunks.join('');
    },
  };
}

describe('black run argument parsing', () => {
  it('accepts a positional prompt and flags', () => {
    const parsed = cli.parseArgs([
      'Value',
      'AAPL',
      '--agent',
      'eclipse-agent',
      '--timeout',
      '12',
      '--json',
    ]);
    expect(parsed.prompt).toBe('Value AAPL');
    expect(parsed.agentId).toBe('eclipse-agent');
    expect(parsed.timeoutMs).toBe(12_000);
    expect(parsed.json).toBe(true);
  });

  it('supports --flag=value and --', () => {
    expect(cli.parseArgs(['--server=http://localhost:3100', 'ask']).server).toBe(
      'http://localhost:3100',
    );
    expect(cli.parseArgs(['--', '--not-a-flag']).prompt).toBe('--not-a-flag');
  });

  it('rejects an unknown option and a bad timeout', () => {
    expect(() => cli.parseArgs(['--nope'])).toThrow(/unknown option/);
    expect(() => cli.parseArgs(['--timeout', '0'])).toThrow(/positive/);
    expect(() => cli.parseArgs(['--timeout', 'abc'])).toThrow(/positive/);
  });

  it('leaves --input - for stdin (it is not prompt text)', () => {
    expect(cli.parseArgs(['--input', '-']).prompt).toBe('');
    expect(cli.parseArgs(['--input', 'inline text']).prompt).toBe('inline text');
  });
});

describe('SSE parsing', () => {
  it('handles CRLF, multi-line data and comments', () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const parser = cli.createSseParser((event, data) => events.push({ event, data }));
    parser.push(': keepalive\r\n\r\nevent: model.delta\r\ndata: {"text":"hi"}\r\n\r\n');
    parser.push('event: client.final\ndata: {"status":"completed",');
    parser.push('\ndata: "output":"done"}\n\n');
    expect(events[0]).toEqual({ event: 'model.delta', data: { text: 'hi' } });
    expect(events[1]).toEqual({
      event: 'client.final',
      data: { status: 'completed', output: 'done' },
    });
  });

  it('keeps a non-JSON body as text', () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const parser = cli.createSseParser((event, data) => events.push({ event, data }));
    parser.push('event: client.error\ndata: not json\n\n');
    expect(events[0]).toEqual({ event: 'client.error', data: 'not json' });
  });
});

describe('exit classification', () => {
  it('maps a completed run to 0 and a provider failure to 4', () => {
    expect(cli.exitForFinal({ status: 'completed' })).toBe(cli.EXIT.OK);
    expect(cli.exitForFinal({ status: 'failed', errorCode: 'PROVIDER_NOT_CONFIGURED' })).toBe(
      cli.EXIT.PROVIDER,
    );
    expect(cli.exitForFinal({ status: 'failed', errorCode: 'POLICY_REFUSED' })).toBe(
      cli.EXIT.REFUSED,
    );
    expect(cli.exitForFinal({ status: 'cancelled' })).toBe(cli.EXIT.CANCELLED);
  });

  it('maps HTTP failures', () => {
    expect(cli.exitForHttp(400)).toBe(cli.EXIT.REFUSED);
    expect(cli.exitForHttp(503, 'RUNTIME_STARTING')).toBe(cli.EXIT.UNAVAILABLE);
    expect(cli.exitForHttp(503, 'PROVIDER_NOT_CONFIGURED')).toBe(cli.EXIT.PROVIDER);
  });
});

describe('streamRun', () => {
  it('returns the final answer and exit 0', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const result = await cli.streamRun(streamOptions(), {
      fetchImpl: async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return sse([
          { event: 'model.delta', data: { text: 'Hel' } },
          { event: 'model.delta', data: { text: 'lo' } },
          { event: 'client.final', data: { runId: 'run_1', status: 'completed', output: 'Hello' } },
          { event: 'stream.end', data: {} },
        ]);
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.final?.output).toBe('Hello');
    expect(calls[0].url).toBe('http://127.0.0.1:9/api/harness/chat/stream');
    expect(JSON.parse(String(calls[0].init.body)).query).toBe('hello');
  });

  it('returns a provider code and the message on a 503', async () => {
    const result = await cli.streamRun(streamOptions(), {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'no provider', code: 'PROVIDER_NOT_CONFIGURED' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(result.exitCode).toBe(cli.EXIT.PROVIDER);
    expect(result.error).toMatch(/no provider/);
  });

  it('fails when the stream ends without a final frame', async () => {
    const result = await cli.streamRun(streamOptions(), {
      fetchImpl: async () => sse([{ event: 'model.delta', data: { text: 'partial' } }]),
    });
    expect(result.exitCode).toBe(cli.EXIT.RUN_FAILED);
    expect(result.error).toMatch(/without a final/);
  });

  it('treats a network failure as runtime unavailable', async () => {
    const result = await cli.streamRun(streamOptions(), {
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(result.exitCode).toBe(cli.EXIT.UNAVAILABLE);
  });
});

describe('main', () => {
  it('prints the answer and returns 0', async () => {
    const stdout = sink();
    const stderr = sink();
    const code = await cli.main(['say hi'], {
      stdin: { isTTY: true },
      stdout,
      stderr,
      fetchImpl: async () =>
        sse([
          { event: 'client.final', data: { status: 'completed', output: 'hi there' } },
          { event: 'stream.end', data: {} },
        ]),
    });
    expect(code).toBe(0);
    expect(stdout.text()).toBe('hi there\n');
    expect(stderr.text()).toBe('');
  });

  it('--json emits JSONL and a terminal cli.result', async () => {
    const stdout = sink();
    const stderr = sink();
    const code = await cli.main(['hi', '--json'], {
      stdin: { isTTY: true },
      stdout,
      stderr,
      fetchImpl: async () =>
        sse([{ event: 'client.final', data: { status: 'completed', output: 'ok' } }]),
    });
    const lines = stdout
      .text()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { event?: string; data?: { exitCode?: number } });
    expect(code).toBe(0);
    expect(lines.some((l) => l.event === 'client.final')).toBe(true);
    expect(lines.at(-1)).toMatchObject({ event: 'cli.result', data: { exitCode: 0 } });
  });

  it('refuses an empty prompt without calling the server', async () => {
    const stderr = sink();
    let called = false;
    const code = await cli.main([], {
      stdin: { isTTY: true },
      stdout: sink(),
      stderr,
      fetchImpl: async () => {
        called = true;
        return sse([]);
      },
    });
    expect(code).toBe(cli.EXIT.REFUSED);
    expect(called).toBe(false);
    expect(stderr.text()).toMatch(/prompt is required/);
  });

  it('writes --out answer.md and run.json', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'black-cli-'));
    const code = await cli.main(['hi', '--out', out], {
      stdin: { isTTY: true },
      stdout: sink(),
      stderr: sink(),
      fetchImpl: async () =>
        sse([{ event: 'client.final', data: { status: 'completed', output: 'saved' } }]),
    });
    expect(code).toBe(0);
    expect(fs.readFileSync(path.join(out, 'answer.md'), 'utf8')).toBe('saved');
    expect(JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')).output).toBe('saved');
    fs.rmSync(out, { recursive: true, force: true });
  });
});
