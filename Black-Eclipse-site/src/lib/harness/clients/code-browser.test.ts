import { afterEach, describe, expect, it, vi } from 'vitest';
import { browseFolders, listTrustedRoots } from './code-browser';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workspace picker client', () => {
  it('stays same-origin when the app is opened on localhost', async () => {
    vi.stubGlobal('window', { location: { hostname: 'localhost', port: '3100' } });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response(
          JSON.stringify({ success: true, path: null, parent: null, entries: [], truncated: false, reason: null, roots: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    await browseFolders();
    await listTrustedRoots();

    // A localhost -> 127.0.0.1 hop is cross-origin and gets rejected by the
    // loopback server's preflight guard, leaving the picker blank.
    expect(calls).toEqual(['/api/workspace/browse', '/api/workspace/roots']);
  });
});
