import { describe, it, expect } from 'vitest';
import {
  computeKeepAliveOrder,
  HEAVY_TABS,
  KEEP_ALIVE_MAX,
} from './use-keep-alive-tabs';

describe('computeKeepAliveOrder', () => {
  it('keeps chat plus at most one other tab under KEEP_ALIVE_MAX=2', () => {
    expect(KEEP_ALIVE_MAX).toBe(2);
    let order = computeKeepAliveOrder(['chat'], 'news');
    expect(order).toEqual(['chat', 'news']);

    order = computeKeepAliveOrder(order, 'alerts');
    expect(order).toEqual(['chat', 'alerts']);

    order = computeKeepAliveOrder(order, 'chat');
    expect(order).toEqual(['alerts', 'chat']);
  });

  it('evicts the previous non-chat tab when switching between heavy tabs', () => {
    let order = computeKeepAliveOrder(['chat'], 'charts');
    expect(order).toEqual(['chat', 'charts']);

    order = computeKeepAliveOrder(order, 'code');
    expect(order).toEqual(['chat', 'code']);
    expect(order).not.toContain('charts');
  });

  it('classifies canvas/WebGL/editor tabs as heavy', () => {
    for (const tab of ['charts', 'investor-eye', 'code', 'browser', 'graph-studio'] as const) {
      expect(HEAVY_TABS.has(tab)).toBe(true);
    }
    expect(HEAVY_TABS.has('chat')).toBe(false);
    expect(HEAVY_TABS.has('news')).toBe(false);
  });
});
