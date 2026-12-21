'use client';

import { useEffect, useRef, useState } from 'react';
import { AsciiProgress } from '@/components/ui/ascii-loader';
import { getBootProgress, subscribeBootProgress, installBootFetchTracking } from '@/lib/fetch-progress';
import { hasDesktopShell } from '@/lib/desktop/window-glass';

// Inside the Tauri desktop shell, the native splash already covers server boot,
// so showing a second full-screen overlay creates a double-loader flash.
// Outside the shell (or before hydration), keep a lightweight fade-out loader.
export function GlobalLoader({ maxDelay = 450 }: { maxDelay?: number }) {
  const [visible, setVisible] = useState(false);
  const [pct, setPct] = useState(1);
  const totalRef = useRef(getBootProgress().total);
  const doneRef = useRef(getBootProgress().done);

  useEffect(() => {
    if (hasDesktopShell()) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), maxDelay);
    return () => clearTimeout(t);
  }, [maxDelay]);

  // Patch window.fetch once so boot requests advance the tracker.
  useEffect(() => {
    if (!visible) return;
    const uninstall = installBootFetchTracking();
    const unsubscribe = subscribeBootProgress((s) => {
      totalRef.current = s.total;
      doneRef.current = s.done;
    });
    return () => {
      unsubscribe();
      uninstall();
    };
  }, [visible]);

  // Guaranteed count-up: every 120ms bump the percentage by at least one
  // step so the number visibly climbs 1 → 100 over maxDelay, while the real
  // fetch ratio can push it forward faster when endpoints resolve early.
  useEffect(() => {
    if (!visible) return;
    const start = performance.now();
    const id = setInterval(() => {
      const elapsed = performance.now() - start;
      const timePct = Math.min(99, Math.round((elapsed / maxDelay) * 100));
      const realPct = totalRef.current > 0
        ? Math.round((doneRef.current / totalRef.current) * 100)
        : 0;
      setPct(Math.max(timePct, realPct));
    }, 120);
    return () => clearInterval(id);
  }, [maxDelay, visible]);

  if (!visible) return null;

  const shown = Math.min(100, Math.max(1, pct));

  return (
    <div className="be-boot-overlay pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center gap-5 bg-background/98 backdrop-blur-md" data-global-loader data-pct={Math.floor(shown)}>
       <AsciiProgress pct={shown} label="" size={32} />
    </div>
  );
}
