'use client';

import { useEffect, useRef, useState } from 'react';
import type { DiagramBlock } from '@/lib/response/contract';
import { layoutDiagram, type DiagramLayout } from '@/lib/response/diagram-layout';

/** Measures an element's content width; 720 px fallback for SSR/first paint. */
export function useElementWidth<T extends HTMLElement>(fallback = 720) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      if (next > 0) setWidth((prev) => (Math.abs(prev - next) >= 8 ? next : prev));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}

export interface DiagramLayoutState {
  layout: DiagramLayout | null;
  error: string | null;
}

/** Runs the async ELK-backed layout, memoized by block + bucketed width. */
export function useDiagramLayout(block: DiagramBlock, maxWidth: number): DiagramLayoutState {
  const [state, setState] = useState<DiagramLayoutState>({ layout: null, error: null });
  const bucket = Math.max(280, Math.round(maxWidth / 32) * 32);

  useEffect(() => {
    let cancelled = false;
    setState((prev) => ({ layout: prev.layout, error: null }));
    layoutDiagram(block, { maxWidth: bucket })
      .then((layout) => {
        if (!cancelled) setState({ layout, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Diagram layout failed.';
        setState({ layout: null, error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [block, bucket]);

  return state;
}
