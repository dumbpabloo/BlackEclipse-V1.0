import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const requireCjs = createRequire(path.join(process.cwd(), 'scripts', 'lib', 'cli-artifacts.js'));
const cli = requireCjs(path.join(process.cwd(), 'scripts', 'lib', 'cli-artifacts.js')) as {
  EXIT: Record<string, number>;
  main: (argv: string[], deps?: Record<string, unknown>) => Promise<number>;
  sha256: (buffer: Buffer) => string;
};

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

const BYTES = Buffer.from('%PDF-1.4 test');
const DIGEST = crypto.createHash('sha256').update(BYTES).digest('hex');

function artifact(overrides: Record<string, unknown> = {}) {
  return {
    id: 'art_1',
    name: 'memo.pdf',
    category: 'document',
    sizeBytes: BYTES.length,
    checksum: DIGEST,
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('black artifacts', () => {
  it('lists artifacts as a table', async () => {
    const stdout = sink();
    const code = await cli.main(['list'], {
      stdout,
      stderr: sink(),
      fetchImpl: async () => json({ artifacts: [artifact()] }),
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain('art_1');
    expect(stdout.text()).toContain('memo.pdf');
  });

  it('lists as JSON', async () => {
    const stdout = sink();
    const code = await cli.main(['list', '--json'], {
      stdout,
      stderr: sink(),
      fetchImpl: async () => json({ artifacts: [artifact()] }),
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout.text()).artifacts[0].name).toBe('memo.pdf');
  });

  it('downloads by id and verifies the checksum', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'black-artifacts-'));
    const stdout = sink();
    const stderr = sink();
    const code = await cli.main(['get', 'art_1', '--out', out], {
      stdout,
      stderr,
      fetchImpl: async (url: string) => {
        if (url.includes('/download')) {
          return new Response(BYTES, { status: 200 });
        }
        return json({ artifact: artifact() });
      },
    });
    expect(code).toBe(0);
    const target = path.join(out, 'memo.pdf');
    expect(fs.readFileSync(target)).toEqual(BYTES);
    expect(stdout.text().trim()).toBe(target);
    expect(stderr.text()).toContain(DIGEST);
    fs.rmSync(out, { recursive: true, force: true });
  });

  it('refuses a checksum mismatch', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'black-artifacts-'));
    const code = await cli.main(['get', 'art_1', '--out', out], {
      stdout: sink(),
      stderr: sink(),
      fetchImpl: async (url: string) => {
        if (url.includes('/download')) return new Response(Buffer.from('tampered'), { status: 200 });
        return json({ artifact: artifact() });
      },
    });
    expect(code).toBe(1);
    expect(fs.existsSync(path.join(out, 'memo.pdf'))).toBe(false);
    fs.rmSync(out, { recursive: true, force: true });
  });

  it('resolves by name and refuses an ambiguous match', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'black-artifacts-'));
    const code = await cli.main(['get', 'memo.pdf', '--out', out], {
      stdout: sink(),
      stderr: sink(),
      fetchImpl: async () =>
        json({
          artifacts: [
            artifact({ id: 'art_1' }),
            artifact({ id: 'art_2', checksum: 'other' }),
          ],
        }),
    });
    expect(code).toBe(2);
    fs.rmSync(out, { recursive: true, force: true });
  });

  it('maps a 404 to refused and a network failure to unavailable', async () => {
    const refused = await cli.main(['get', 'art_missing'], {
      stdout: sink(),
      stderr: sink(),
      fetchImpl: async () => json({ error: 'not found' }, 404),
    });
    expect(refused).toBe(2);

    const unavailable = await cli.main(['list'], {
      stdout: sink(),
      stderr: sink(),
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(unavailable).toBe(3);
  });
});
