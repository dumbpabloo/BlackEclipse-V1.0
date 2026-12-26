import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchVisualSidecarText, findInThread } from './thread-find';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('findInThread', () => {
  it('matches both message prose and visual text sidecars', () => {
    const messages = [
      { id: 'm1', role: 'user' as const, content: 'Compare NVDA vs AMD' },
      {
        id: 'm2',
        role: 'assistant' as const,
        content: 'NVDA led on margin expansion.',
        visuals: [{ attachmentId: 'vis_1', title: 'Margin Comparison', hasTextSidecar: true }],
      },
    ];
    const sidecars = {
      vis_1: 'Operating Margin 62.4% vs 21.8% Sharpe 1.92',
    };

    const hits = findInThread(messages, 'sharpe', sidecars);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      messageId: 'm2',
      source: 'visual',
      visualId: 'vis_1',
      label: 'Margin Comparison',
    });

    const proseHits = findInThread(messages, 'margin', sidecars);
    expect(proseHits).toHaveLength(2);
    expect(proseHits[0].source).toBe('prose');
    expect(proseHits[1].source).toBe('visual');
  });

  it('returns empty array for blank query', () => {
    expect(findInThread([{ id: 'm1', role: 'user', content: 'hello' }], '   ')).toEqual([]);
  });
});

describe('fetchVisualSidecarText', () => {
  it('uses the signed message URL for the sidecar request', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/text?')) return new Response('sidecar body', { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const text = await fetchVisualSidecarText(
      'vis_1',
      '/api/visuals/vis_1?sig=abc&exp=9999999999',
    );
    expect(text).toBe('sidecar body');
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/api/visuals/vis_1/text?sig=abc&exp=9999999999',
    );
  });

  it('returns null on a failed fetch so callers can retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 503 })));
    expect(await fetchVisualSidecarText('vis_missing')).toBeNull();
  });
});
