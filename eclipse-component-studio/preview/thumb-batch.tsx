import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComponentPropHint } from '../shared/types';
import { PreviewBoundary, buildPreviewProps, renderStory } from './workbench';

export interface ThumbJob {
  name: string;
  file: string;
  moduleUrl: string;
  hints: ComponentPropHint[];
  propsInferred: boolean;
}

type ThumbStatus = 'ready' | 'empty' | 'error';

let root: Root | null = null;
let generation = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function nextFrame(): Promise<void> {
  return new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
}

/** Wait until an async chart surface (Plotly, ECharts, canvas, SVG image) has painted. */
async function waitForChartPreview(container: HTMLElement): Promise<void> {
  const host = container.querySelector('[data-ecs-chart-preview]') as HTMLElement | null;
  if (!host) return;
  const kind = host.getAttribute('data-ecs-chart-preview') || 'svg';
  if (kind === 'svg') {
    await sleep(40);
    await nextFrame();
    return;
  }
  const deadline = Date.now() + (kind === 'plotly' || kind === 'python' ? 15000 : 6000);
  for (;;) {
    let ready = false;
    if (kind === 'plotly') {
      const controls = host.querySelector('[data-testid="chart-view-controls"]');
      const unavailable = /chart library is unavailable/i.test(host.textContent ?? '');
      ready = Boolean(controls) || unavailable;
    } else if (kind === 'python') {
      const img = host.querySelector('img[data-testid="python-chart-image"]') as HTMLImageElement | null;
      const error = host.querySelector('[data-testid="response-chart-error"]');
      ready = Boolean(img && img.complete && img.naturalWidth > 0) || Boolean(error);
    } else if (kind === 'echarts') {
      const instance = host.querySelector('[_echarts_instance_]');
      const canvas = instance?.querySelector('canvas') as HTMLCanvasElement | null;
      ready = Boolean(instance && canvas && canvas.width > 0 && canvas.height > 0);
    } else if (kind === 'canvas') {
      const canvas = host.querySelector('canvas[role="img"]') as HTMLCanvasElement | null;
      ready = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
    }
    if (ready || Date.now() >= deadline) break;
    await sleep(30);
    await nextFrame();
  }
  // Let Lottie/ECharts entry animation and Plotly's first paint settle.
  await sleep(kind === 'plotly' ? 180 : 220);
  await nextFrame();
}

/**
 * Renders one component into the thumbnail stage and resolves as soon as its first
 * painted frame is available. The engine keeps a few of these pages warm and calls
 * this repeatedly so 854 previews do not pay a full page navigation + app boot each.
 */
async function renderThumbJob(job: ThumbJob): Promise<ThumbStatus> {
  const ticket = ++generation;
  const container = document.getElementById('root');
  if (!container) return 'error';
  if (root) {
    root.unmount();
    root = null;
  }
  container.replaceChildren();

  const setLastError = (message: string) => {
    (window as unknown as { __ecsThumbLastError?: string }).__ecsThumbLastError = message;
  };
  setLastError('');

  let Component: React.ComponentType<Record<string, unknown>>;
  let mod: Record<string, unknown>;
  try {
    mod = (await import(/* @vite-ignore */ job.moduleUrl)) as Record<string, unknown>;
    const candidate = mod[job.name] ?? mod.default;
    if (typeof candidate !== 'function') {
      setLastError(`Export "${job.name}" was not found.`);
      return 'error';
    }
    Component = candidate as React.ComponentType<Record<string, unknown>>;
  } catch (error) {
    setLastError(error instanceof Error ? error.message : String(error));
    return 'error';
  }
  if (ticket !== generation) return 'error';

  let boundaryError: Error | null = null;
  const props = buildPreviewProps(job.name, job.hints ?? []);
  const story = renderStory(job.name, job.file, Component, mod);
  const nextRoot = createRoot(container);
  root = nextRoot;
  nextRoot.render(
    <div className="ecs-thumb-stage" data-ecs-thumb-stage data-ecs-thumb-ready="loading">
      <PreviewBoundary
        resetKey={`${job.name}:${job.moduleUrl}`}
        onError={(error) => {
          boundaryError = error;
          setLastError(error.message);
        }}
      >
        {story ?? <Component {...props} />}
      </PreviewBoundary>
    </div>,
  );

  await nextFrame();
  await nextFrame();
  if (ticket !== generation) return 'error';

  // Wait briefly for lazy child content / effects to paint anchors. Synchronous
  // components hit the first check and return immediately.
  let anchors = 0;
  for (let attempt = 0; attempt < 26; attempt += 1) {
    if (boundaryError) return 'error';
    // Portals (dialogs, menus, loaders) mount under document.body, outside #root.
    anchors = document.querySelectorAll('[data-ecs-source]').length;
    if (anchors > 0) break;
    await sleep(20);
  }
  if (boundaryError) return 'error';
  if (anchors === 0) return 'empty';

  await Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), sleep(70)]);
  await waitForChartPreview(container);
  await nextFrame();
  if (boundaryError) return 'error';
  container.querySelector('[data-ecs-thumb-stage]')?.setAttribute('data-ecs-thumb-ready', 'ready');
  return 'ready';
}

declare global {
  interface Window {
    __ecsThumbBatch?: (job: ThumbJob) => Promise<ThumbStatus>;
    __ecsThumbLastError?: string;
  }
}

window.__ecsThumbBatch = renderThumbJob;
window.dispatchEvent(new Event('ecs-thumb-batch-ready'));
