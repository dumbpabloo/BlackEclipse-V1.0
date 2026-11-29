import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The preference modules read `window.localStorage` lazily, so a small DOM-free
// shim is enough to exercise the per-session contract.
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
  removeItem(key: string) { this.map.delete(key); }
  clear() { this.map.clear(); }
  key(index: number) { return [...this.map.keys()][index] ?? null; }
  get length() { return this.map.size; }
}

describe('per-session composer modes', () => {
  beforeEach(() => {
    vi.resetModules();
    const storage = new MemoryStorage();
    vi.stubGlobal('window', {
      localStorage: storage,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    });
    vi.stubGlobal('CustomEvent', class { constructor(public type: string, public init?: unknown) {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps one conversation\u2019s plan mode out of another', async () => {
    const { getPlanMode, setPlanMode } = await import('./plan-mode');
    setPlanMode('on', 'chat-a');
    setPlanMode('off', 'chat-b');
    expect(getPlanMode('chat-a')).toBe('on');
    expect(getPlanMode('chat-b')).toBe('off');
  });

  it('carries the landing choice into the first conversation on adoption', async () => {
    const { adoptPlanMode, getPlanMode, setPlanMode } = await import('./plan-mode');
    setPlanMode('on', '__new__');
    // Before adoption the new id has no entry of its own.
    expect(getPlanMode('chat-new')).toBe('auto');
    adoptPlanMode('chat-new');
    expect(getPlanMode('chat-new')).toBe('on');
  });

  it('scopes quant and choices modes independently too', async () => {
    const { getQuantMode, setQuantMode } = await import('./quant-mode');
    const { getChoicesMode, setChoicesMode } = await import('./choices-mode');
    setQuantMode('on', 'chat-a');
    setChoicesMode('off', 'chat-a');
    expect(getQuantMode('chat-b')).toBe('auto');
    expect(getChoicesMode('chat-b')).toBe('auto');
    expect(getQuantMode('chat-a')).toBe('on');
  });
});
