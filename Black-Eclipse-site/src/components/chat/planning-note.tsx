'use client';

// ── PlanningNote — a live run's interim narration, kept in its place ─────────
// Between tool calls the model narrates what it is about to do. That text is
// progress, not the answer. Rendering it as full-width answer prose (or a
// carded paragraph wall) buried the real reply, so it renders as a quiet
// left-rail list of steps — no background, no card — clamped by step count.
// The final answer replaces it at full prominence when the turn settles.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { splitTraceSteps } from '@/lib/chat/trace-steps';
import { buildPlanningRail } from '@/lib/chat/planning-rail';
import { cn } from '@/lib/utils';
import { Markdown } from './markdown';
import { PROSE_MEASURE } from './chat-layout';

interface RailGeometry {
  width: number;
  height: number;
  d: string;
  gradStart: number;
  limeOffset: number;
}

export function PlanningNote({
  content,
  compact = false,
  streaming = true,
}: {
  content: string;
  compact?: boolean;
  streaming?: boolean;
}) {
  const steps = useMemo(() => splitTraceSteps(content), [content]);
  const listRef = useRef<HTMLOListElement>(null);
  const [rail, setRail] = useState<RailGeometry | null>(null);
  const gradId = `plan-rail-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const measureRail = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const listRect = list.getBoundingClientRect();
    const rows = Array.from(list.children) as HTMLElement[];
    const centers = rows.map((row) => {
      const text = (row.firstElementChild as HTMLElement | null) ?? row;
      const rect = text.getBoundingClientRect();
      const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || 21;
      return rect.top - listRect.top + lineHeight / 2;
    });
    const width = list.offsetWidth;
    const height = list.offsetHeight;
    const geometry = buildPlanningRail(centers, height);
    if (!geometry || width <= 0 || height <= 0) {
      setRail(null);
      return;
    }
    setRail((prev) =>
      prev &&
      prev.width === width &&
      prev.height === height &&
      prev.d === geometry.d &&
      prev.gradStart === geometry.gradStart &&
      prev.limeOffset === geometry.limeOffset
        ? prev
        : { width, height, ...geometry },
    );
  }, []);

  // Re-measure after content, expansion, density or text-scale changes; the
  // ResizeObserver below covers container width changes between renders.
  useLayoutEffect(() => {
    measureRail();
  }, [measureRail, content, compact]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureRail);
    observer.observe(list);
    for (const row of Array.from(list.children)) observer.observe(row);
    window.addEventListener('resize', measureRail);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measureRail);
    };
  }, [measureRail, compact, steps.length]);

  if (steps.length === 0) return null;

  return (
    <div className={cn(PROSE_MEASURE, compact ? 'mb-1' : 'mb-1.5')}>
      <div className="relative">
        {rail && (
          <svg
            aria-hidden="true"
            width={rail.width}
            height={rail.height}
            viewBox={`0 0 ${rail.width} ${rail.height}`}
            className="pointer-events-none absolute left-0 top-0 overflow-visible"
          >
            <defs>
              <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={rail.height}>
                <stop
                  offset="0"
                  style={{ stopColor: 'color-mix(in srgb, var(--muted-foreground) 48%, var(--background))' }}
                />
                <stop
                  offset={rail.gradStart}
                  style={{ stopColor: 'color-mix(in srgb, var(--muted-foreground) 70%, var(--background))' }}
                />
                <stop offset={rail.limeOffset} style={{ stopColor: 'rgb(var(--brand-rgb))' }} />
                <stop offset="1" style={{ stopColor: 'rgb(var(--brand-rgb))' }} />
              </linearGradient>
            </defs>
            <path
              d={rail.d}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        <ol ref={listRef} className="relative">
          {steps.map((step, i) => {
            const latest = i === steps.length - 1;
            return (
              <li key={i} className={cn('pl-[38px]', !latest && 'pb-2')}>
                <Markdown
                  content={step}
                  compact
                  streaming={streaming}
                  muted
                  className={cn(
                    latest ? 'text-foreground' : 'text-foreground/75',
                    compact ? 'text-[12.5px]' : 'text-[13px]',
                  )}
                />
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
