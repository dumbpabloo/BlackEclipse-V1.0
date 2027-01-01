'use client';

// Warm the Graph-mode screens ONLY when the user enters Graph Studio mode.
// Previously this prefetched React Flow + ELK unconditionally 15s after boot,
// pulling ~3.4 MB of JS into V8 even for sessions that never open Graph Studio.

import { useEffect, useRef } from 'react';
import { useSidebarConfigStore } from '@/lib/sidebar/store';

export function GraphScreenPrefetch() {
  const mode = useSidebarConfigStore((s) => s.mode);
  const prefetched = useRef(false);

  useEffect(() => {
    if (mode !== 'graph' || prefetched.current) return;
    prefetched.current = true;
    let idleId: number | null = null;
    const prefetch = () => {
      void import('@/components/screens/overview/overview-screen');
      void import('@/components/screens/tables/tables-screen');
    };
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(prefetch, { timeout: 2000 });
    } else {
      prefetch();
    }
    return () => {
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [mode]);

  return null;
}
