import React from 'react';
import { ArrowClockwise, CursorClick, Hand } from '@phosphor-icons/react';
import { useStudio } from '../store';
import { Spinner, cx } from '../ui/primitives';

export function Canvas() {
  const scenarioId = useStudio((s) => s.scenarioId);
  const componentName = useStudio((s) => s.componentName);
  const scenarios = useStudio((s) => s.scenarios);
  const previewUrl = useStudio((s) => s.previewUrl);
  const previewReady = useStudio((s) => s.previewReady);
  const sessionLoading = useStudio((s) => s.sessionLoading);
  const width = useStudio((s) => s.width);
  const fit = useStudio((s) => s.fit);
  const mode = useStudio((s) => s.mode);
  const theme = useStudio((s) => s.theme);
  const attachPreviewWindow = useStudio((s) => s.attachPreviewWindow);
  const loadScenario = useStudio((s) => s.loadScenario);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ w: 900, h: 700 });

  React.useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = () => setSize({ w: node.clientWidth, h: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const pad = 26;
  const availableW = Math.max(240, size.w - pad * 2);
  const availableH = Math.max(320, size.h - pad * 2);
  const scale = fit ? Math.max(0.2, Math.min(1, availableW / width)) : 1;
  const frameH = Math.max(320, Math.round(availableH / scale));
  const wrapperW = Math.round(width * scale);
  const wrapperH = Math.min(availableH, frameH * scale);
  const scenario = scenarios.find((s) => s.id === scenarioId);
  const loading = sessionLoading || !previewReady;

  return (
    <div ref={containerRef} className="studio-canvas relative flex min-h-0 min-w-0 flex-1 overflow-auto">
      {/* Canvas meta strip */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-3 p-4">
        <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-white/[0.07] bg-[rgba(12,14,17,0.78)] px-2.5 py-1.5 backdrop-blur-md">
          <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" />
          <span className="max-w-[260px] truncate text-[11px] font-medium text-studio-text">{componentName ?? scenario?.title ?? 'No scenario'}</span>
          <span className="h-3.5 w-px bg-white/10" />
          <span className="font-mono-ui text-[10px] text-studio-muted">{width} × {frameH}</span>
          <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-studio-muted">{Math.round(scale * 100)}%</span>
          <span className="rounded-md border border-studio-border bg-studio-raised px-1.5 py-0.5 text-[10px] text-studio-muted">{componentName ? 'Component source' : 'Fixture preview'}</span>
        </div>
        <div className="pointer-events-auto flex items-center gap-1.5">
          <div
            className={cx(
              'flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[10.5px] backdrop-blur-md',
              mode === 'inspect' ? 'border-[rgba(163,255,74,0.22)] bg-[rgba(12,14,17,0.78)] text-studio-accent' : 'border-[rgba(255,200,87,0.22)] bg-[rgba(12,14,17,0.78)] text-studio-amber',
            )}
          >
            {mode === 'inspect' ? <CursorClick size={12} /> : <Hand size={12} />}
            {mode === 'inspect' ? 'Click an element to inspect' : 'Interact mode — pointer events reach the component'}
          </div>
          <button
            type="button"
            title="Reload preview"
            aria-label="Reload preview"
            onClick={() => void loadScenario(scenarioId)}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.07] bg-[rgba(12,14,17,0.78)] text-studio-muted backdrop-blur-md transition-colors hover:text-studio-text"
          >
            <ArrowClockwise size={14} />
          </button>
        </div>
      </div>

      {/* Iframe stage */}
      <div className="flex min-h-0 w-full flex-1 items-center justify-center" style={{ padding: pad, minWidth: wrapperW + pad * 2 }}>
        {previewUrl ? (
          <div
            className="relative shrink-0 overflow-hidden rounded-[14px] border border-white/[0.09] bg-[#070809] shadow-[0_14px_38px_rgba(0,0,0,0.42)]"
            style={{ width: wrapperW, height: wrapperH }}
          >
            <iframe
              key={previewUrl}
              title="Eclipse UI preview"
              src={previewUrl}
              className="ecs-iframe origin-top-left"
              style={{ width, height: frameH, transform: `scale(${scale})` }}
              onLoad={(event) => attachPreviewWindow(event.currentTarget.contentWindow)}
              tabIndex={-1}
            />
            {loading ? (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-[rgba(8,10,13,0.82)] backdrop-blur-[3px]">
                <Spinner size={20} />
                <div className="text-center">
                  <p className="text-[12px] font-medium text-studio-text">{componentName ? `Mounting ${componentName} from Eclipse source` : 'Starting real-component preview'}</p>
                  <p className="mt-1 max-w-[280px] text-[11px] leading-relaxed text-studio-muted">
                    {componentName ? 'Loading the module in the isolated harness. The checkout stays read-only.' : 'Loading Eclipse source through the Vite harness. Your checkout stays read-only.'}
                  </p>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-studio-border px-6 py-8 text-center">
            <p className="text-[12px] font-medium text-studio-text">No preview yet</p>
            <p className="mt-1 text-[11px] text-studio-muted">Choose a scenario from the left rail.</p>
          </div>
        )}
      </div>

      {/* Bottom hint */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-3">
        <div className="rounded-full border border-white/[0.06] bg-[rgba(10,12,15,0.72)] px-3 py-1 text-[10px] text-studio-muted backdrop-blur-md">
          {theme === 'dark' ? 'Dark' : 'Light'} preview · {mode === 'inspect' ? 'Inspect mode blocks clicks so every component is selectable' : 'Interact mode lets you open menus and type in inputs'}
        </div>
      </div>
    </div>
  );
}
