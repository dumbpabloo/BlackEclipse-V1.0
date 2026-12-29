import { describe, expect, it, vi } from 'vitest';

import { flattenExperimentTree, listExperiments } from './experiments-browser';

describe('experiments-browser', () => {
  it('flattens nested ExperimentService.tree() response shape', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        tree: {
          rootId: null,
          count: 2,
          tree: [
            {
              id: 'exp_root',
              name: 'mom_root',
              hypothesis: '20d momentum',
              rootId: 'exp_root',
              parentId: null,
              status: 'COMPLETED',
              children: [
                {
                  id: 'exp_child',
                  name: 'mom_vol',
                  hypothesis: 'vol scaled',
                  rootId: 'exp_root',
                  parentId: 'exp_root',
                  status: 'RUNNING',
                  children: [],
                },
              ],
            },
          ],
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const nodes = await listExperiments();
      expect(nodes.map((n) => n.id)).toEqual(['exp_root', 'exp_child']);
      expect(nodes[0].children).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards against duplicate IDs while flattening', () => {
    const res = flattenExperimentTree([
      { id: 'a', name: 'a', hypothesis: '', rootId: 'a', status: 'COMPLETED' },
      { id: 'a', name: 'a-dup', hypothesis: '', rootId: 'a', status: 'FAILED' },
    ]);
    expect(res).toHaveLength(1);
    expect(res[0].name).toBe('a');
  });
});
