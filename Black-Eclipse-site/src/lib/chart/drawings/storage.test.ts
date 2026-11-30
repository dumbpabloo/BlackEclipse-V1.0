import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartDrawing } from '@/lib/chart/types';
import { DRAWINGS_KEY, loadSavedDrawings, saveDrawings } from './storage';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

const trend: ChartDrawing = {
  id: 'd1',
  type: 'trendline',
  visible: true,
  locked: false,
  style: { color: '#fff', width: 1 },
  createdAt: 1,
  updatedAt: 1,
  start: { time: 1, price: 100 },
  end: { time: 2, price: 105 },
};

describe('drawing storage', () => {
  it('round-trips drawings per symbol without case sensitivity', () => {
    saveDrawings('aapl', [trend]);
    expect(loadSavedDrawings('AAPL')).toEqual([trend]);
    expect(loadSavedDrawings('MSFT')).toEqual([]);
    expect(JSON.parse(store.get(DRAWINGS_KEY)!)).toHaveProperty('AAPL');
  });

  it('returns [] for corrupt data and keeps the payload', () => {
    store.set(DRAWINGS_KEY, '{oops');
    expect(loadSavedDrawings('AAPL')).toEqual([]);
    expect(store.get(DRAWINGS_KEY)).toBe('{oops');
  });
});
