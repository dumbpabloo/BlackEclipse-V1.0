// Sandboxed Chart Tool runtime (browser).
//
// A sandboxed JS tool runs in a hidden iframe with `sandbox="allow-scripts"`
// (NO allow-same-origin) and a strict CSP (`default-src 'none'; script-src
// 'unsafe-inline'`). It cannot touch the app DOM, storage, cookies or network;
// it receives a plain-data snapshot via postMessage and returns a validated
// display list. If anything throws or times out, the iframe is destroyed and
// the host renders an explicit unavailable note.

import type {
  ChartToolAttachment, ChartToolRecord, ChartToolSnapshot, DisplayCommand, ToolRenderOutput,
} from './types';

export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline';";
export const SANDBOX_HOST_SOURCE = 'chart-tool-host';
export const SANDBOX_PAGE_SOURCE = 'chart-tool-sandbox';

/** The bootstrap that lives inside the isolated iframe. */
export const SANDBOX_BOOTSTRAP = `
(function () {
  var tool = null;
  var seq = 0;
  var HOST = ${JSON.stringify(SANDBOX_HOST_SOURCE)};
  var PAGE = ${JSON.stringify(SANDBOX_PAGE_SOURCE)};
  function errorText(err) {
    return String((err && err.message) || err || 'sandbox error').slice(0, 400);
  }
  function post(message) {
    try { parent.postMessage({ source: PAGE, ...message }, '*'); } catch (e) { /* parent unavailable */ }
  }
  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || data.source !== HOST) return;
    if (data.type === 'init') {
      try {
        // The tool source is wrapped with shadowed globals plus the iframe's
        // CSP: network, DOM of the app, storage and parent access are blocked.
        var factory = new Function(
          'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
          'document', 'window', 'parent', 'top', 'localStorage', 'sessionStorage',
          'indexedDB', 'navigator', 'crypto', 'postMessage', 'globalThis', 'self',
          '"use strict";\\n' + String(data.source || '') +
          '\\n; return { compute: typeof compute === "function" ? compute : null, draw: typeof draw === "function" ? draw : null };'
        );
        var mod = factory(
          undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, undefined
        );
        tool = { mod: mod, state: null };
        post({ type: 'ready', id: data.id });
      } catch (err) {
        post({ type: 'error', id: data.id, error: errorText(err) });
      }
      return;
    }
    if (data.type === 'run') {
      try {
        if (!tool) throw new Error('tool is not initialised');
        var next = tool.state;
        if (tool.mod.compute) {
          next = tool.mod.compute(data.snapshot, data.params || {}, data.full ? null : tool.state);
        } else {
          next = {};
        }
        tool.state = next;
        var out = tool.mod.draw ? tool.mod.draw(next, data.params || {}, data.settings || {}) : { commands: [] };
        var display = Array.isArray(out) ? out : (out && Array.isArray(out.commands) ? out.commands : []);
        var readout = out && Array.isArray(out.readout) ? out.readout : [];
        var domain = out && out.domain && Number.isFinite(out.domain.min) && Number.isFinite(out.domain.max)
          ? { min: out.domain.min, max: out.domain.max } : null;
        post({ type: 'result', id: data.id, display: display, readout: readout, domain: domain });
      } catch (err) {
        post({ type: 'error', id: data.id, error: errorText(err) });
      }
    }
  });
  post({ type: 'boot' });
})();
`;

export function buildSandboxSrcdoc(): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`,
    '</head><body><script>',
    SANDBOX_BOOTSTRAP,
    '</script></body></html>',
  ].join('');
}

export function sandboxIframeAttributes(): { sandbox: string; srcdoc: string; title: string; ariaHidden: string } {
  return {
    sandbox: 'allow-scripts',
    srcdoc: buildSandboxSrcdoc(),
    title: 'Chart tool sandbox',
    ariaHidden: 'true',
  };
}

export function extractSandboxSource(record: ChartToolRecord): string | null {
  const source = record.source;
  if (typeof source === 'string') return source;
  if (source && typeof source === 'object' && typeof (source as { source?: unknown }).source === 'string') {
    return String((source as { source: string }).source);
  }
  return null;
}

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface SandboxRunResult {
  display: DisplayCommand[];
  readout: Array<{ label: string; value: string; color?: string }>;
  domain?: { min: number; max: number };
}

/** One hidden iframe bound to one tool instance. Browser-only. */
export class SandboxToolFrame {
  private iframe: HTMLIFrameElement | null = null;
  private ready = false;
  private pending = new Map<number, Pending>();
  private seq = 1;
  private source = '';
  private destroyed = false;
  private timeoutMs = 2000;

  private onMessage = (event: MessageEvent) => {
    const data = event.data as { source?: string; type?: string; id?: number; error?: string } | null;
    if (!data || data.source !== SANDBOX_PAGE_SOURCE) return;
    if (this.iframe && event.source !== this.iframe.contentWindow) return;
    if (data.type === 'boot' && this.iframe) {
      this.post({ type: 'init', id: 0, source: this.source });
      return;
    }
    if (data.type === 'ready') {
      this.ready = true;
      const init = this.pending.get(0);
      if (init) {
        clearTimeout(init.timer);
        this.pending.delete(0);
        init.resolve({ ready: true });
      }
      return;
    }
    if (data.type === 'result' || data.type === 'error') {
      const id = typeof data.id === 'number' ? data.id : -1;
      const pending = this.pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      if (data.type === 'error') pending.reject(new Error(data.error || 'sandbox tool error'));
      else pending.resolve(data as Record<string, unknown>);
    }
  };

  private post(message: Record<string, unknown>): void {
    if (!this.iframe?.contentWindow) throw new Error('sandbox iframe is not attached');
    this.iframe.contentWindow.postMessage({ source: SANDBOX_HOST_SOURCE, ...message }, '*');
  }

  private wait(id: number, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`tool sandbox timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  async init(record: ChartToolRecord): Promise<void> {
    if (typeof document === 'undefined') throw new Error('tool sandbox needs a browser document');
    const source = extractSandboxSource(record);
    if (!source) throw new Error('sandboxed tool has no JavaScript source');
    this.destroy();
    this.destroyed = false;
    this.ready = false;
    this.source = source;
    this.timeoutMs = record.manifest.limits?.timeoutMs ?? 2000;
    const attrs = sandboxIframeAttributes();
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', attrs.sandbox);
    iframe.setAttribute('title', attrs.title);
    iframe.setAttribute('aria-hidden', attrs.ariaHidden);
    iframe.style.display = 'none';
    iframe.srcdoc = attrs.srcdoc;
    window.addEventListener('message', this.onMessage);
    const ready = this.wait(0, Math.max(500, this.timeoutMs));
    this.iframe = iframe;
    document.body.appendChild(iframe);
    await ready;
  }

  async run(input: {
    snapshot: ChartToolSnapshot;
    params: Record<string, unknown>;
    settings: Record<string, unknown>;
    full?: boolean;
  }): Promise<SandboxRunResult> {
    if (this.destroyed || !this.iframe) throw new Error('sandbox is not ready');
    const id = this.seq++;
    const pending = this.wait(id, this.timeoutMs);
    this.post({
      type: 'run', id, snapshot: input.snapshot, params: input.params,
      settings: input.settings, full: input.full !== false,
    });
    const result = await pending;
    const display = Array.isArray(result.display) ? (result.display as DisplayCommand[]) : [];
    const readout = Array.isArray(result.readout) ? (result.readout as SandboxRunResult['readout']) : [];
    const domain = result.domain && typeof result.domain === 'object' ? (result.domain as SandboxRunResult['domain']) : undefined;
    return { display, readout, domain };
  }

  destroy(): void {
    this.destroyed = true;
    this.ready = false;
    if (typeof window !== 'undefined') window.removeEventListener('message', this.onMessage);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('sandbox destroyed'));
    }
    this.pending.clear();
    try { this.iframe?.remove(); } catch { /* already removed */ }
    this.iframe = null;
  }
}

export class SandboxChartToolRuntime {
  private frames = new Map<string, SandboxToolFrame>();

  async run(
    attachment: ChartToolAttachment,
    record: ChartToolRecord,
    snapshot: ChartToolSnapshot,
  ): Promise<ToolRenderOutput> {
    const base: ToolRenderOutput = {
      instanceId: attachment.instanceId,
      toolId: record.slug,
      title: record.manifest.name,
      placement: attachment.placement,
      display: [],
      readout: [],
      unavailable: null,
    };
    if (record.status !== 'active') {
      const message = 'Tool is tested but not activated. Ask the assistant to activate it first.';
      return { ...base, display: [{ t: 'unavailable', message }], unavailable: message };
    }
    let frame = this.frames.get(attachment.instanceId);
    try {
      if (!frame) {
        frame = new SandboxToolFrame();
        this.frames.set(attachment.instanceId, frame);
        await frame.init(record);
      }
      const result = await frame.run({
        snapshot,
        params: attachment.params ?? {},
        settings: attachment.settings ?? {},
        full: true,
      });
      return { ...base, display: result.display, readout: result.readout, domain: result.domain };
    } catch (err) {
      this.drop(attachment.instanceId);
      const message = err instanceof Error ? err.message : String(err);
      return {
        ...base,
        display: [{ t: 'unavailable', message: `${record.manifest.name} unavailable: ${message}` }],
        unavailable: message,
      };
    }
  }

  drop(instanceId: string): void {
    const frame = this.frames.get(instanceId);
    if (frame) frame.destroy();
    this.frames.delete(instanceId);
  }

  destroy(): void {
    for (const frame of this.frames.values()) frame.destroy();
    this.frames.clear();
  }
}
