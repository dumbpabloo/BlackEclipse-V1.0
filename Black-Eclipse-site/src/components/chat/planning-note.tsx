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
  spine: string;
  branches: string;
  gradStart: number;
  limeOffset: number;
  cycle: number;
}

// Theme-aware Ember Drift: the spine and branches stay a crisp neutral grey and
// never bloom. The neutral strokes use a solid colour inside one opacity group
// so overlapping branch elbows never double-blend into darker/lighter patches.
const RAIL_NEUTRAL = 'var(--foreground)';
const RAIL_NEUTRAL_OPACITY = 0.32;
const RAIL_CLEAR = 'color-mix(in srgb, var(--primary) 0%, transparent)';
const RAIL_RAMP = [
  RAIL_CLEAR,
  RAIL_CLEAR,
  'color-mix(in srgb, var(--primary) 45%, transparent)',
  'var(--primary)',
  'color-mix(in srgb, var(--brand-accent) 42%, #ffffff)',
  'var(--brand-accent)',
  'color-mix(in srgb, var(--brand-accent) 40%, transparent)',
  RAIL_CLEAR,
  RAIL_CLEAR,
] as const;

/** One single accent band at the top; the rAF translate carries it top→bottom. */
function buildBandStops(spanPx: number, height: number): { offset: number; color: string }[] {
  const cycle = RAIL_RAMP.length;
  const stops = RAIL_RAMP.map((color, i) => ({
    offset: Math.min(1, ((i / cycle) * spanPx) / height),
    color,
  }));
  stops.push({ offset: 1, color: RAIL_RAMP[0] });
  return stops;
}

// Two different reduce-motion signals, treated like the voice fire field:
//   * the app's own reduce-motion / animations-off switches mean the user asked
//     this app for no motion -> static rail with the accent frozen at the latest
//     step.
//   * the OS "animation effects" off setting reports prefers-reduced-motion.
//     That must not freeze a LIVE working indicator into a still image, so the
//     sweep continues at a calmer pace and the bloom stops breathing.
function useRailMotion(): 'full' | 'calm' | 'off' {
  const [mode, setMode] = useState<'full' | 'calm' | 'off'>('full');
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      const root = document.documentElement;
      const off =
        root.classList.contains('a11y-reduce-motion') ||
        root.classList.contains('theme-no-anim') ||
        root.classList.contains('motion-off');
      setMode(off ? 'off' : media.matches ? 'calm' : 'full');
    };
    sync();
    media.addEventListener('change', sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      media.removeEventListener('change', sync);
      observer.disconnect();
    };
  }, []);
  return mode;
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
  const gradientRef = useRef<SVGLinearGradientElement>(null);
  const motion = useRailMotion();
  const animates = motion !== 'off';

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
      prev.spine === geometry.spine &&
      prev.branches === geometry.branches &&
      prev.gradStart === geometry.gradStart &&
      prev.limeOffset === geometry.limeOffset &&
      prev.cycle === geometry.cycle
        ? prev
        : { width, height, ...geometry },
    );
  }, []);

  // Single narrow accent band traveling down the one continuous rail.
  const bandSpan = rail ? Math.min(rail.cycle, rail.height) : 0;
  const bandStops = useMemo(
    () => buildBandStops(bandSpan, rail?.height ?? 1),
    [bandSpan, rail?.height],
  );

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

  // Drive the descending band with rAF on the gradient transform instead of
  // SMIL: SMIL <animateTransform> inserted after load can stay frozen, while an
  // explicit transform always moves and cleanly obeys the motion switches.
  useEffect(() => {
    const gradient = gradientRef.current;
    if (!animates || !rail || !gradient) return;
    const durationMs = motion === 'calm' ? 5200 : 2800;
    let frame = 0;
    let startedAt: number | null = null;
    const tick = (now: number) => {
      if (startedAt === null) startedAt = now;
      const phase = ((now - startedAt) % durationMs) / durationMs;
      gradient.setAttribute('gradientTransform', `translate(0 ${phase * rail.height})`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [animates, motion, rail]);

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
              {animates ? (
                <linearGradient
                  ref={gradientRef}
                  id={gradId}
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2="0"
                  y2={rail.height}
                  gradientTransform="translate(0 0)"
                >
                  {bandStops.map((stop, i) => (
                    <stop key={i} offset={stop.offset} style={{ stopColor: stop.color }} />
                  ))}
                </linearGradient>
              ) : (
                // Static fallback: clear everywhere except the latest-step brand
                // band, so the blurred glow layers never paint the neutral grey.
                <linearGradient
                  id={gradId}
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2="0"
                  y2={rail.height}
                >
                  <stop offset="0" style={{ stopColor: RAIL_CLEAR }} />
                  <stop
                    offset={Math.max(0, rail.limeOffset - 0.18)}
                    style={{ stopColor: RAIL_CLEAR }}
                  />
                  <stop offset={rail.limeOffset} style={{ stopColor: 'var(--primary)' }} />
                  <stop offset="1" style={{ stopColor: 'var(--primary)' }} />
                </linearGradient>
              )}
            </defs>
            {/* Neutral structure: one uniform-opacity group so branch elbows
                overlapping the spine never produce different opacity patches. */}
            <g
              fill="none"
              stroke={RAIL_NEUTRAL}
              opacity={RAIL_NEUTRAL_OPACITY}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={rail.branches} strokeWidth={1.5} />
              <path d={rail.spine} strokeWidth={2} />
            </g>
            {/* Themed glow on the combined path: root and branches light together. */}
            <path
              d={rail.d}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={5}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="planning-rail-glow"
              style={{ filter: 'blur(2px)' }}
            />
            <path
              d={rail.d}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={2.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="planning-rail-soft"
              style={{ filter: 'blur(0.8px)' }}
            />
            <path
              d={rail.d}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.85}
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
