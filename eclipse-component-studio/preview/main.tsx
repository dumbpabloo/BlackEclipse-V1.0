import React from 'react';
import { createRoot } from 'react-dom/client';
import './.ecs-entry.css';
import './preview.css';
import { initRuntime, sanitizeLegacyEclipseCss } from './runtime';
import { ComponentWorkbench } from './workbench';
import { SCENARIOS } from '../shared/scenarios';
import type { ComponentPropHint } from '../shared/types';

// Preview fixture guard: components may call fetch on mount. Allow same-origin module
// assets only; block API and third-party requests so a component browser preview can
// never hit a backend, broker, or external service.
const nativeFetch = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const resolved = new URL(raw, window.location.href);
    const sameOrigin = resolved.origin === window.location.origin;
    const isApi = resolved.pathname.startsWith('/api/');
    const isBlocked = !sameOrigin || isApi || resolved.port === '4317';
    if (isBlocked) return Promise.reject(new Error(`Preview network access is disabled (${resolved.origin}${resolved.pathname}).`));
  } catch {
    // If the URL cannot be parsed, fall through to the native fetch so the component sees the real error.
  }
  return nativeFetch(input as RequestInfo, init);
}) as typeof window.fetch;

const params = new URLSearchParams(window.location.search);
const scenarioId = params.get('scenario') || SCENARIOS[0].id;
const componentName = params.get('component');
const componentFile = params.get('file') || '';
const moduleUrl = params.get('module') || '';
const propsInferred = params.get('propsInferred') === '1';
let hints: ComponentPropHint[] = [];
try {
  hints = JSON.parse(params.get('props') || '[]') as ComponentPropHint[];
} catch {
  hints = [];
}
const isComponentRoute = Boolean(componentName && moduleUrl);
const thumbMode = params.get('thumb') === '1';
const isBatchRoute = params.get('batch') === '1';
if (thumbMode || isBatchRoute) document.documentElement.classList.add('ecs-thumb-doc');

function MissingScenario() {
  return (
    <div className="rounded-2xl border border-white/15 glass-card p-6 text-sm text-foreground">
      <p className="font-medium">Preview scenario not found</p>
      <p className="mt-1 text-muted-foreground">{scenarioId}</p>
    </div>
  );
}

async function boot() {
  sanitizeLegacyEclipseCss();
  window.setTimeout(sanitizeLegacyEclipseCss, 60);
  if (isBatchRoute) {
    // Warm thumbnail worker page: no app tree upfront. Each job mounts the component
    // through window.__ecsThumbBatch on this already-booted document.
    await import('./thumb-batch');
    return;
  }

  if (isComponentRoute && componentName) {
    // No StrictMode here: in dev it doubles the dynamic import/render effects for every
    // preview, adding noticeable latency for no benefit inside an isolated fixture document.
    createRoot(document.getElementById('root')!).render(
      <div className="ecs-scenario">
        <ComponentWorkbench
          componentName={componentName}
          file={componentFile}
          moduleUrl={moduleUrl}
          hints={hints}
          propsInferred={propsInferred}
          thumbMode={thumbMode}
          onStageReady={() => initRuntime(`component:${componentName}`)}
        />
      </div>,
    );
    return;
  }

  // Scenario modules (and the Eclipse components they compose) are loaded only on the
  // scenario route so component thumbnails and the single-component editor never pay
  // for them on first paint.
  const { SCENARIO_COMPONENTS } = await import('./scenarios');
  const Scenario = SCENARIO_COMPONENTS[scenarioId];
  createRoot(document.getElementById('root')!).render(
    <div className="ecs-scenario">{Scenario ? <Scenario /> : <MissingScenario />}</div>,
  );
  window.setTimeout(() => initRuntime(scenarioId), 0);
}

void boot();
