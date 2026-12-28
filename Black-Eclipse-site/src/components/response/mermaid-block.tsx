'use client';

// ── MermaidBlock — hardened declarative technical diagrams ────────────────────
// Renders a Mermaid definition (sequence, ER, class, state, gantt, flowchart, …)
// with `securityLevel: 'strict'`, SVG sanitization, Code/Diagram toggle, Retry,
// and Lightbox expand. Mermaid is dynamically imported only when needed.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Code, Maximize2, Minimize2, RefreshCw } from '@/lib/icons';
import { useDarkScheme } from '@/hooks/use-dark-scheme';
import { repairMermaid } from '@/lib/response/mermaid-repair';
import { NoticeCard } from './blocks';
import { findMermaidInjectionDirective, sanitizeMermaidSvg } from './mermaid-sanitize';

function useStableId(): string {
  const ref = useRef<string | null>(null);
  if (ref.current === null) {
    ref.current = `eclipse-mermaid-${Math.random().toString(36).slice(2, 10)}`;
  }
  return ref.current;
}

export interface MermaidBlockProps {
  diagram: string;
  title?: string;
  description?: string;
}

let mermaidQueue: Promise<unknown> = Promise.resolve();
function runMermaidSerial<T>(task: () => Promise<T>): Promise<T> {
  const run = mermaidQueue.then(task, task);
  mermaidQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function MermaidBlock({ diagram, title, description }: MermaidBlockProps) {
  const baseId = useStableId();
  const isDark = useDarkScheme();
  const [error, setError] = useState<string | null>(null);
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [showCode, setShowCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const trimmed = diagram?.trim() ?? '';
    if (!trimmed) {
      setSvgMarkup('');
      return;
    }

    const blocked = findMermaidInjectionDirective(trimmed);
    if (blocked) {
      setError(blocked);
      setSvgMarkup('');
      return;
    }

    const source = repairMermaid(trimmed);
    runMermaidSerial(async () => {
      const mermaid = (await import('mermaid')).default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: isDark ? 'dark' : 'default',
        fontFamily: 'var(--font-sans, sans-serif)',
        // Long labels wrap inside nodes and diagrams scale to the chat width
        // instead of overflowing or colliding.
        flowchart: { useMaxWidth: true, htmlLabels: true, wrappingWidth: 220, padding: 12 },
        sequence: { useMaxWidth: true, wrap: true },
        class: { useMaxWidth: true },
        state: { useMaxWidth: true },
      });
      return mermaid.render(`${baseId}-${retryCount}-svg`, source);
    })
      .then(({ svg }) => {
        if (cancelled) return;
        setSvgMarkup(sanitizeMermaidSvg(svg));
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Invalid Mermaid diagram');
          setSvgMarkup('');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [diagram, baseId, isDark, retryCount]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  return (
    <figure className="w-full">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        {title ? (
          <figcaption className="text-sm font-semibold text-foreground">{title}</figcaption>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-white/5 hover:text-foreground cursor-pointer"
            aria-pressed={showCode}
          >
            <Code size={11} />
            <span>{showCode ? 'Diagram' : 'Code'}</span>
          </button>
          {svgMarkup && !showCode && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-white/5 hover:text-foreground cursor-pointer"
              aria-label="Expand diagram"
            >
              <Maximize2 size={11} />
              <span>Expand</span>
            </button>
          )}
        </div>
      </div>

      {showCode ? (
        <pre className="glass-card-subtle overflow-auto rounded-xl p-3 font-mono text-[11px] text-foreground/85">
          {diagram}
        </pre>
      ) : error ? (
        <NoticeCard tone="danger" icon={AlertTriangle} title="Diagram could not be rendered">
          <p className="mt-1 font-mono text-[10px] text-foreground/60">{error}</p>
          <button
            type="button"
            onClick={() => setRetryCount((c) => c + 1)}
            className="mt-2 inline-flex items-center gap-1 rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-foreground/85 hover:bg-white/5 cursor-pointer"
          >
            <RefreshCw size={10} />
            <span>Retry</span>
          </button>
        </NoticeCard>
      ) : (
        <div className="glass-card-subtle overflow-auto rounded-xl p-3">
          <div
            className="[&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        </div>
      )}

      {description && <figcaption className="sr-only">{description}</figcaption>}

      {expanded &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title ? `${title} (expanded)` : 'Diagram (expanded)'}
            className="fixed inset-0 z-[135] flex items-center justify-center bg-black/80 p-6 backdrop-blur-md"
            onClick={() => setExpanded(false)}
          >
            <div
              className="glass-card flex max-h-[90vh] w-[min(94vw,1200px)] flex-col overflow-hidden rounded-2xl border border-white/10"
              onClick={(ev) => ev.stopPropagation()}
            >
              <header className="flex items-center justify-between border-b border-white/10 px-4 py-2">
                <span className="text-sm font-semibold text-foreground">{title || 'Diagram'}</span>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <Minimize2 size={12} />
                  <span>Close</span>
                </button>
              </header>
              <div
                className="min-h-0 flex-1 overflow-auto p-6 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
                dangerouslySetInnerHTML={{ __html: svgMarkup }}
              />
            </div>
          </div>,
          document.body,
        )}
    </figure>
  );
}

export default MermaidBlock;
