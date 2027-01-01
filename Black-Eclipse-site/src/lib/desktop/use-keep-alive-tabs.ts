'use client';

// Bounded keep-alive for the tabbed SPA shell.
//
// Memory contract (docs/performance-memory.md): chat + at most ONE other
// screen stays mounted. Canvas/WebGL/editor-heavy tabs also unmount 15 s after
// being left, releasing their DOM, ECharts instances, Monaco models and WebGL
// contexts. They remount on return from persisted stores/API state.

import { useEffect, useRef, useState } from 'react';
import type { AppTab } from '@/lib/app-tabs';

/** Total mounted screens, including chat. */
export const KEEP_ALIVE_MAX = 2;
/** Grace period before a hidden heavy tab is unmounted. */
export const HEAVY_UNMOUNT_MS = 15_000;
export const HEAVY_TABS: ReadonlySet<AppTab> = new Set<AppTab>([
  'charts', 'investor-eye', 'browser', 'code', 'backtest', 'strategy-studio',
  'research-data', 'factor-lab', 'ml-lab', 'ui-builder', 'graph-studio',
  'overview', 'tables', 'chart',
]);

/** Pure bounded LRU calculation for keep-alive tabs (chat + at most one other). */
export function computeKeepAliveOrder(
  order: readonly AppTab[],
  activeTab: AppTab,
  maxMounted = KEEP_ALIVE_MAX,
): AppTab[] {
  if (order[order.length - 1] === activeTab) return [...order];
  const next = [...order.filter((tab) => tab !== activeTab), activeTab];
  const others = next.filter((tab) => tab !== 'chat');
  while (others.length > Math.max(1, maxMounted - 1)) others.shift();
  const kept = new Set<AppTab>(others);
  if (next.includes('chat')) kept.add('chat');
  kept.add(activeTab);
  return next.filter((tab) => kept.has(tab));
}

export function useKeepAliveTabs(activeTab: AppTab): Set<AppTab> {
  const [visited, setVisited] = useState<Set<AppTab>>(() => new Set([activeTab]));
  const visitOrderRef = useRef<AppTab[]>([activeTab]);
  const activeTabRef = useRef<AppTab>(activeTab);
  const heavyTimersRef = useRef<Map<AppTab, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    activeTabRef.current = activeTab;
    const order = visitOrderRef.current;
    if (order[order.length - 1] === activeTab) return;
    const bounded = computeKeepAliveOrder(order, activeTab);
    const boundedSet = new Set<AppTab>(bounded);
    visitOrderRef.current = bounded;
    setVisited(boundedSet);

    // Clear timers for any tab that became active OR was already evicted by LRU.
    for (const [tab, timer] of heavyTimersRef.current.entries()) {
      if (tab === activeTab || !boundedSet.has(tab)) {
        clearTimeout(timer);
        heavyTimersRef.current.delete(tab);
      }
    }
    for (const tab of bounded) {
      if (tab === activeTab || !HEAVY_TABS.has(tab)) continue;
      if (heavyTimersRef.current.has(tab)) continue;
      const timer = setTimeout(() => {
        heavyTimersRef.current.delete(tab);
        if (activeTabRef.current === tab) return;
        visitOrderRef.current = visitOrderRef.current.filter((entry) => entry !== tab);
        setVisited((prev) => {
          if (!prev.has(tab) || activeTabRef.current === tab) return prev;
          const nextVisited = new Set(prev);
          nextVisited.delete(tab);
          return nextVisited;
        });
      }, HEAVY_UNMOUNT_MS);
      heavyTimersRef.current.set(tab, timer);
    }
  }, [activeTab]);

  useEffect(() => () => {
    for (const timer of heavyTimersRef.current.values()) clearTimeout(timer);
    heavyTimersRef.current.clear();
  }, []);

  return visited;
}
