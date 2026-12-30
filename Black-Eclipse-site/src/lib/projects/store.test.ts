import { beforeEach, describe, expect, it } from 'vitest';
import type { TrustedRoot } from '@/lib/harness/clients/code-client';
import { useWorkspaceProjectsStore } from './store';

const sub: TrustedRoot = {
  id: 'root_sub',
  path: 'C:\\demo\\sub',
  label: 'Sub',
  createdAt: '2026-01-01T00:00:00Z',
  lastUsedAt: null,
  selected: true,
};

describe('workspace projects store', () => {
  beforeEach(() => {
    useWorkspaceProjectsStore.setState({
      roots: [],
      defaultRoot: null,
      fallbackRoot: null,
      selectedRootId: null,
      loaded: false,
    });
  });

  it('keeps the tree fallback root stable when a sub-project is selected', () => {
    const store = useWorkspaceProjectsStore;
    store.getState().setRootsSnapshot([sub], 'C:\\demo\\sub', 'ready', 'C:\\repo', 'root_sub');
    expect(store.getState().fallbackRoot).toBe('C:\\repo');
    expect(store.getState().selectedRootId).toBe('root_sub');
    expect(store.getState().defaultRoot).toBe('C:\\demo\\sub');
  });

  it('does not lose the fallback root on a partial snapshot', () => {
    const store = useWorkspaceProjectsStore;
    store.getState().setRootsSnapshot([sub], 'C:\\demo\\sub', 'ready', 'C:\\repo', 'root_sub');
    store.getState().setRootsSnapshot([sub], 'C:\\demo\\sub', 'ready');
    expect(store.getState().fallbackRoot).toBe('C:\\repo');
    expect(store.getState().selectedRootId).toBe('root_sub');
  });
});
