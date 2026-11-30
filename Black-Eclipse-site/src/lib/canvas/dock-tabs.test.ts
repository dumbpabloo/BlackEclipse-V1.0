import { describe, expect, it } from 'vitest';
import {
  DOCK_TABS,
  DOCK_TAB_SPECS,
  automationStateLabel,
  formatFileSize,
  isDockTab,
  loadDockTab,
  moveDockTab,
  runStatusLabel,
  saveDockTab,
  tabIndex,
  tabSpec,
} from './dock-tabs';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = { ...initial };
  return {
    getItem: (key: string) => values[key] ?? null,
    setItem: (key: string, value: string) => {
      values[key] = value;
    },
    dump: () => values,
  };
}

describe('canvas dock tabs', () => {
  it('exposes exactly the four surfaces', () => {
    expect(DOCK_TABS).toEqual(['canvas', 'files', 'runs', 'browser', 'status']);
    expect(DOCK_TAB_SPECS.map((spec) => spec.label)).toEqual(['Canvas', 'Files', 'Runs', 'Browser', 'Status']);
    expect(DOCK_TAB_SPECS.every((spec) => spec.hint.length > 20)).toBe(true);
  });

  it('remembers a valid tab and falls back to Canvas otherwise', () => {
    const storage = memoryStorage();
    expect(loadDockTab(storage)).toBe('canvas');
    saveDockTab(storage, 'runs');
    expect(storage.dump().be_canvas_dock_tab).toBe('runs');
    expect(loadDockTab(storage)).toBe('runs');
    expect(loadDockTab(memoryStorage({ be_canvas_dock_tab: 'nope' }))).toBe('canvas');
    expect(loadDockTab(null)).toBe('canvas');
  });

  it('survives storage that throws (quota / private mode)', () => {
    const bad = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadDockTab(bad)).toBe('canvas');
    expect(() => saveDockTab(bad, 'files')).not.toThrow();
  });

  it('cycles with arrow keys and clamps an unknown tab', () => {
    expect(moveDockTab('canvas', 1)).toBe('files');
    expect(moveDockTab('status', 1)).toBe('canvas');
    expect(moveDockTab('canvas', -1)).toBe('status');
    expect(isDockTab('runs')).toBe(true);
    expect(isDockTab('bogus')).toBe(false);
    expect(tabIndex('status')).toBe(4);
    expect(tabSpec('files').label).toBe('Files');
  });

  it('formats statuses and sizes honestly', () => {
    expect(runStatusLabel('completed')).toBe('Completed');
    expect(runStatusLabel('failed')).toBe('Failed');
    expect(runStatusLabel('weird_state')).toBe('Weird_state');
    expect(runStatusLabel('')).toBe('Unknown');
    expect(automationStateLabel('paused')).toBe('Paused');
    expect(automationStateLabel('')).toBe('Unknown');
    expect(formatFileSize(12)).toBe('12 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(formatFileSize(-1)).toBe('—');
    expect(formatFileSize(Number.NaN)).toBe('—');
  });
});
