import type { ProjectIndex } from './indexer';

type Priority = 'high' | 'low';

interface QueueItem {
  url: string;
  priority: Priority;
}

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

const MAX_SEEN = 8000;
const MAX_LOW_SEEN = 2600;

/**
 * Warms the preview Vite transform cache for a component's module graph without a browser.
 * Requests loopback module URLs and follows their emitted static/dynamic imports so the
 * editor iframe resolves an already-transformed graph when a card is opened.
 */
export class ModulePrefetcher {
  private seen = new Set<string>();
  private high: string[] = [];
  private low: string[] = [];
  private active = 0;
  private generation = 0;
  private lowQueued = 0;

  constructor(
    private readonly previewBase: string,
    private readonly concurrency = 4,
  ) {}

  reset(): void {
    this.generation += 1;
    this.seen.clear();
    this.high = [];
    this.low = [];
    this.lowQueued = 0;
  }

  warmComponent(index: ProjectIndex, file: string, priority: Priority): void {
    const root = index.siteRoot.replace(/\\/g, '/');
    const url = `${this.previewBase}/@fs/${root}/${file.replace(/^\/+/, '')}`;
    this.enqueue(url, priority);
  }

  private enqueue(rawUrl: string, priority: Priority): void {
    let url: string;
    try {
      const parsed = new URL(rawUrl, this.previewBase);
      if (parsed.origin !== new URL(this.previewBase).origin) return;
      if (!/^https?:$/.test(parsed.protocol)) return;
      if (parsed.pathname.startsWith('/@vite/client') || parsed.pathname.startsWith('/@react-refresh')) return;
      if (parsed.pathname.includes('/node_modules/.vite/deps/')) return;
      parsed.hash = '';
      url = parsed.toString();
    } catch {
      return;
    }
    if (this.seen.has(url)) return;
    if (this.seen.size >= MAX_SEEN) return;
    if (priority === 'low' && this.lowQueued >= MAX_LOW_SEEN) return;
    this.seen.add(url);
    if (priority === 'high') this.high.push(url);
    else {
      this.low.push(url);
      this.lowQueued += 1;
    }
    this.pump();
  }

  private pump(): void {
    while (this.active < this.concurrency && (this.high.length > 0 || this.low.length > 0)) {
      const priority: Priority = this.high.length > 0 ? 'high' : 'low';
      const url = priority === 'high' ? this.high.pop() : this.low.pop();
      if (!url) break;
      if (priority === 'low') this.lowQueued = Math.max(0, this.lowQueued - 1);
      this.active += 1;
      const generation = this.generation;
      void this.fetchModule(url, priority, generation).finally(() => {
        this.active = Math.max(0, this.active - 1);
        this.pump();
      });
    }
  }

  private async fetchModule(url: string, priority: Priority, generation: number): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        if (generation === this.generation) this.seen.delete(url);
        await response.arrayBuffer().catch(() => undefined);
        return;
      }
      const contentType = response.headers.get('content-type') || '';
      const body = await response.text();
      if (generation !== this.generation) return;
      if (!/javascript|ecmascript/i.test(contentType)) return;
      // Avoid parsing huge prebundled chunks that have no local source imports.
      if (body.length > 2_000_000) return;
      const specs = new Set<string>();
      for (const pattern of IMPORT_PATTERNS) {
        pattern.lastIndex = 0;
        for (const match of body.matchAll(pattern)) specs.add(match[1]);
      }
      for (const spec of specs) {
        if (!spec || spec.startsWith('data:') || spec.startsWith('http:') || spec.startsWith('https:') || spec.startsWith('#')) continue;
        if (spec.includes('?html-proxy') || spec.includes('&html-proxy')) continue;
        try {
          const resolved = new URL(spec, url).toString();
          this.enqueue(resolved, priority === 'high' ? 'high' : 'low');
        } catch {
          // ignore malformed specifiers
        }
      }
    } catch {
      if (generation === this.generation) this.seen.delete(url);
    } finally {
      clearTimeout(timer);
    }
  }
}
