import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS } from '../shared/scenarios';
import type { EditSpec, IncomingTarget } from '../shared/types';
import { indexProject, resolveSiteRoot, type ProjectIndex } from './indexer';
import { ModulePrefetcher } from './module-prefetch';
import { SessionManager } from './session';
import { ThumbnailService } from './thumbnails';

const engineDir = path.dirname(fileURLToPath(import.meta.url));
const studioDir = path.resolve(engineDir, '..');
const PORT = Number(process.env.ECS_ENGINE_PORT || 4317);
const PREVIEW_BASE = (process.env.ECS_PREVIEW_URL || `http://127.0.0.1:${process.env.ECS_PREVIEW_PORT || 4319}`).replace(/\/$/, '');
const UI_ORIGINS = new Set([
  'http://127.0.0.1:4318',
  'http://localhost:4318',
  'http://127.0.0.1:4317',
  'http://localhost:4317',
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost',
]);

let currentIndex: ProjectIndex | null = null;
let sourceWatcher: fs.FSWatcher | null = null;
let sourceWatchTimer: NodeJS.Timeout | null = null;
const sessions = new SessionManager(() => currentIndex);
const thumbnails = new ThumbnailService(() => currentIndex, PREVIEW_BASE);
const prefetcher = new ModulePrefetcher(PREVIEW_BASE);

function defaultProjectRoot(): string | null {
  if (process.env.ECS_ECLIPSE_ROOT) return process.env.ECS_ECLIPSE_ROOT;
  const sibling = path.resolve(studioDir, '..', 'Black-Eclipse-site');
  return fs.existsSync(sibling) ? sibling : null;
}

let warmToken = 0;

function warmThumbnails(index: ProjectIndex): void {
  const token = ++warmToken;
  if (process.env.ECS_WARM_THUMBS === '0') return;
  const ordered = [...index.components].sort(
    (a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name) || a.file.localeCompare(b.file),
  );
  const queue = ordered.map((component) => ({ file: component.file, name: component.name }));
  const backgroundWorkers = Math.max(1, Math.min(2, Number(process.env.ECS_WARM_WORKERS || 1)));
  // One gentle background worker walks the whole catalogue so a cold install fills its
  // cache without starving the UI or the first visible cards, which keep the remaining
  // pool slots and always take priority. After the first pass this loop is cache reads.
  const worker = async () => {
    for (;;) {
      if (token !== warmToken) return;
      const next = queue.shift();
      if (!next) return;
      const result = await thumbnails.getComponent(next.file, next.name).catch(() => null);
      if (result && result.status === 'ok' && !result.cached) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    }
  };
  setTimeout(() => {
    if (token !== warmToken) return;
    for (const scenario of SCENARIOS) void thumbnails.getScenario(scenario.id).catch(() => undefined);
    for (let i = 0; i < backgroundWorkers; i += 1) void worker();
  }, 2500);
}

function prefetchPopularModules(index: ProjectIndex): void {
  if (process.env.ECS_PREFETCH_MODULES === '0') return;
  const token = warmToken;
  const ordered = [...index.components].sort(
    (a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name) || a.file.localeCompare(b.file),
  );
  const files: string[] = [];
  for (const component of ordered) {
    if (files.includes(component.file)) continue;
    files.push(component.file);
    if (files.length >= 16) break;
  }
  setTimeout(() => {
    if (token !== warmToken) return;
    for (const file of files) prefetcher.warmComponent(index, file, 'low');
  }, 2500);
}

async function quietReindex(root: string): Promise<void> {
  if (!currentIndex || currentIndex.siteRoot !== root) return;
  try {
    const next = indexProject(root);
    if (!currentIndex || currentIndex.siteRoot !== root) return;
    currentIndex = next;
    prefetcher.reset();
    // Refresh changed thumbnails/catalog without clearing active editing sessions.
    warmThumbnails(next);
    prefetchPopularModules(next);
  } catch {
    // Keep serving the previous index if a transient write left a file half-saved.
  }
}

function startSourceWatcher(index: ProjectIndex): void {
  if (process.env.ECS_WATCH_SOURCE === '0') return;
  try {
    sourceWatcher?.close();
  } catch {
    // ignore close failures
  }
  sourceWatcher = null;
  if (sourceWatchTimer) {
    clearTimeout(sourceWatchTimer);
    sourceWatchTimer = null;
  }
  const srcDir = path.join(index.siteRoot, 'src');
  if (!fs.existsSync(srcDir)) return;
  const root = index.siteRoot;
  let debounce: NodeJS.Timeout | null = null;
  try {
    sourceWatcher = fs.watch(srcDir, { recursive: true }, (_event, filename) => {
      const name = filename ? String(filename) : '';
      if (name && !/\.(tsx?|jsx?|css|json)$/i.test(name)) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        void quietReindex(root);
      }, 900);
      sourceWatchTimer = debounce;
    });
    sourceWatcher.on('error', () => undefined);
  } catch {
    sourceWatcher = null;
  }
}

function openProject(root: string): ProjectIndex {
  const resolved = resolveSiteRoot(root);
  if (!resolved) throw new Error(`"${root}" is not a Black Eclipse checkout (expected src/app/globals.css + package.json).`);
  const index = indexProject(resolved);
  currentIndex = index;
  sessions.clearAll();
  prefetcher.reset();
  // Warm card previews in the background while the Studio UI boots. Failures are silent:
  // the gallery shows source tiles until a card is opened live.
  warmThumbnails(index);
  prefetchPopularModules(index);
  startSourceWatcher(index);
  return index;
}

function json(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 2_000_000) throw new Error('Request body is too large');
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new Error('Request body must be valid JSON');
  }
}

function applyCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && UI_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  }
}

function mimeFor(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function serveStudioDist(pathname: string, res: http.ServerResponse): boolean {
  const distDir = path.join(studioDir, 'dist');
  if (!fs.existsSync(distDir)) return false;
  const safePath = pathname === '/' ? '/index.html' : pathname;
  let file = path.resolve(distDir, `.${safePath}`);
  if (!file.startsWith(path.resolve(distDir) + path.sep) && file !== path.join(distDir, 'index.html')) return false;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(distDir, 'index.html');
  if (!fs.existsSync(file)) return false;
  res.writeHead(200, { 'Content-Type': mimeFor(file), 'Cache-Control': file.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable' });
  fs.createReadStream(file).pipe(res);
  return true;
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const method = req.method ?? 'GET';
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/')) return false;
  applyCors(req, res);
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }

  try {
    if (method === 'GET' && pathname === '/api/health') {
      json(res, 200, {
        ok: true,
        service: 'eclipse-component-studio-engine',
        version: '0.1.0',
        projectOpen: Boolean(currentIndex),
        previewUrl: PREVIEW_BASE,
        thumbnailMode: thumbnails.mode(),
      });
      return true;
    }
    if (method === 'GET' && pathname === '/api/thumbnail') {
      const scenario = url.searchParams.get('scenario');
      const file = url.searchParams.get('file');
      const name = url.searchParams.get('name');
      let result;
      if (scenario) {
        if (!SCENARIOS.some((s) => s.id === scenario)) throw new Error(`Unknown scenario "${scenario}"`);
        result = await thumbnails.getScenario(scenario);
      } else if (file && name) {
        result = await thumbnails.getComponent(file, name);
      } else {
        throw new Error('thumbnail requires scenario OR file + name');
      }
      if (result.status === 'ok') {
        res.writeHead(200, {
          'Content-Type': result.contentType,
          'Content-Length': result.buffer.length,
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end(result.buffer);
      } else {
        json(res, 409, { status: 'unavailable', error: result.reason });
      }
      return true;
    }
    if (method === 'POST' && pathname === '/api/prefetch') {
      const body = await readJson(req);
      const file = typeof body.file === 'string' ? body.file.trim() : '';
      if (!file || !currentIndex) {
        json(res, 200, { queued: false });
        return true;
      }
      const component = currentIndex.components.find((c) => c.file === file);
      if (component) prefetcher.warmComponent(currentIndex, component.file, 'high');
      json(res, 200, { queued: Boolean(component) });
      return true;
    }
    if (method === 'GET' && pathname === '/api/project') {
      if (!currentIndex) {
        json(res, 200, { open: false, summary: null });
        return true;
      }
      json(res, 200, { open: true, summary: currentIndex.summary });
      return true;
    }
    if (method === 'POST' && (pathname === '/api/project/open' || pathname === '/api/project/reindex')) {
      const body = await readJson(req);
      const root = typeof body.root === 'string' && body.root.trim() ? body.root.trim() : currentIndex?.siteRoot ?? defaultProjectRoot();
      if (!root) throw new Error('No project root provided and no default Black-Eclipse-site checkout was found.');
      const started = Date.now();
      const index = openProject(root);
      json(res, 200, { open: true, summary: index.summary, reindexed: pathname.endsWith('reindex'), tookMs: Date.now() - started });
      return true;
    }
    if (method === 'GET' && pathname === '/api/scenarios') {
      json(res, 200, { scenarios: SCENARIOS });
      return true;
    }
    if (method === 'GET' && pathname === '/api/catalog') {
      if (!currentIndex) {
        json(res, 200, { open: false, summary: null, components: [], scenarios: SCENARIOS });
        return true;
      }
      json(res, 200, {
        open: true,
        summary: currentIndex.summary,
        components: currentIndex.components,
        scenarios: SCENARIOS,
      });
      return true;
    }
    if (method === 'POST' && pathname === '/api/session') {
      const body = await readJson(req);
      const scenarioId = typeof body.scenarioId === 'string' && body.scenarioId ? body.scenarioId : SCENARIOS[0].id;
      // `component:<file>#<Name>` sessions are opened from the all-components UI-system browser.
      if (!SCENARIOS.some((s) => s.id === scenarioId) && !scenarioId.startsWith('component:')) throw new Error(`Unknown scenario "${scenarioId}"`);
      json(res, 200, sessions.start(scenarioId));
      return true;
    }

    const match = /^\/api\/session\/([^/]+)(?:\/([a-z]+))?$/.exec(pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const action = match[2] ?? '';
      if (method === 'GET' && action === '') {
        json(res, 200, await sessions.stateById(id));
        return true;
      }
      if (method === 'POST' && action === 'select') {
        const body = await readJson(req);
        const target = body.target as IncomingTarget | undefined;
        if (!target || typeof target.anchor !== 'string' || typeof target.instanceId !== 'string') throw new Error('select requires target {anchor, instanceId, classes}');
        json(res, 200, await sessions.select(id, { ...target, classes: Array.isArray(target.classes) ? target.classes : [] }));
        return true;
      }
      if (method === 'POST' && action === 'edit') {
        const body = await readJson(req);
        const edit: EditSpec = {
          property: body.property as EditSpec['property'],
          value: typeof body.value === 'string' ? body.value : String(body.value ?? ''),
          variant: typeof body.variant === 'string' && body.variant ? body.variant : undefined,
        };
        json(res, 200, await sessions.edit(id, edit));
        return true;
      }
      if (method === 'POST' && action === 'edits') {
        const body = await readJson(req);
        if (!Array.isArray(body.edits)) throw new Error('edits must be an array');
        const edits: EditSpec[] = body.edits.map((raw) => {
          const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
          return {
            property: item.property as EditSpec['property'],
            value: typeof item.value === 'string' ? item.value : String(item.value ?? ''),
            variant: typeof item.variant === 'string' && item.variant ? item.variant : undefined,
          };
        });
        json(res, 200, await sessions.applyEdits(id, edits));
        return true;
      }
      if (method === 'POST' && action === 'reset') {
        json(res, 200, await sessions.resetActive(id));
        return true;
      }
      if (method === 'POST' && action === 'resetall') {
        json(res, 200, await sessions.resetAll(id));
        return true;
      }
      if (method === 'POST' && action === 'undo') {
        json(res, 200, await sessions.undo(id));
        return true;
      }
      if (method === 'POST' && action === 'redo') {
        json(res, 200, await sessions.redo(id));
        return true;
      }
    }

    json(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
    return true;
  } catch (error) {
    json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    if (await handleApi(req, res, url)) return;
    if ((req.method ?? 'GET') === 'GET' && serveStudioDist(url.pathname, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Eclipse Component Studio engine. API lives under /api/*. Run `pnpm dev` for the editor UI.');
  })().catch((error) => {
    if (!res.headersSent) json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    else res.end();
  });
});

server.listen(PORT, '127.0.0.1', () => {
  const defaultRoot = defaultProjectRoot();
  if (defaultRoot && resolveSiteRoot(defaultRoot)) {
    try {
      const index = openProject(defaultRoot);
      console.log(`[engine] indexed ${index.summary.tsxFiles} TSX files, ${index.summary.editableTargets} editable targets, ${index.summary.recipeCount} glass recipes in ${index.summary.indexMs}ms — fingerprint ${index.summary.fingerprint}`);
    } catch (error) {
      console.warn(`[engine] default project could not be opened: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`[engine] http://127.0.0.1:${PORT} (read-only project access; API only; thumbnails: ${thumbnails.mode()})`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void thumbnails.shutdown().finally(() => process.exit(0));
  });
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') console.error(`[engine] port ${PORT} is already in use. Set ECS_ENGINE_PORT to a free port.`);
  else console.error('[engine] server error', error);
  process.exit(1);
});
