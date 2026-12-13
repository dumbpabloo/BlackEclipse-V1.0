import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();

vi.stubGlobal('window', {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  },
});

import {
  WORKBENCH_DEFAULT_WIDTH,
  WORKBENCH_MAX_WIDTH,
  WORKBENCH_MIN_WIDTH,
  useWorkbenchStore,
} from './store';

beforeEach(() => {
  store.clear();
  useWorkbenchStore.setState({
    open: false,
    view: 'launcher',
    lastContent: 'review',
    width: WORKBENCH_DEFAULT_WIDTH,
    hydrated: true,
  });
});

describe('workbench panel', () => {
  it('opens the selected view and returns to the launcher', () => {
    useWorkbenchStore.getState().openView('terminal');
    expect(useWorkbenchStore.getState().open).toBe(true);
    expect(useWorkbenchStore.getState().view).toBe('terminal');
    expect(useWorkbenchStore.getState().lastContent).toBe('terminal');

    useWorkbenchStore.getState().back();
    expect(useWorkbenchStore.getState().view).toBe('launcher');
    expect(useWorkbenchStore.getState().lastContent).toBe('terminal');
  });

  it('toggles open/closed without losing the selected view', () => {
    useWorkbenchStore.getState().openView('files');
    useWorkbenchStore.getState().toggle();
    expect(useWorkbenchStore.getState().open).toBe(false);
    expect(useWorkbenchStore.getState().view).toBe('files');
    useWorkbenchStore.getState().toggle();
    expect(useWorkbenchStore.getState().open).toBe(true);
  });

  it('clamps the width to the dock bounds', () => {
    useWorkbenchStore.getState().setWidth(10);
    expect(useWorkbenchStore.getState().width).toBe(WORKBENCH_MIN_WIDTH);
    useWorkbenchStore.getState().setWidth(5_000);
    expect(useWorkbenchStore.getState().width).toBe(WORKBENCH_MAX_WIDTH);
  });

  it('persists the panel preference', () => {
    useWorkbenchStore.getState().openView('browser');
    useWorkbenchStore.getState().setWidth(512);

    const saved = JSON.parse(store.get('be_workbench_v1') ?? '{}');
    expect(saved).toMatchObject({ open: true, view: 'browser', width: 512 });
  });

  it('hydrates the persisted preference once', () => {
    store.set('be_workbench_v1', JSON.stringify({ open: true, view: 'plugins', width: 444 }));
    useWorkbenchStore.setState({ hydrated: false, open: false, view: 'launcher' });

    useWorkbenchStore.getState().hydrate();

    expect(useWorkbenchStore.getState().open).toBe(true);
    expect(useWorkbenchStore.getState().view).toBe('plugins');
    expect(useWorkbenchStore.getState().width).toBe(444);
    expect(useWorkbenchStore.getState().lastContent).toBe('plugins');
  });
});
