import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { ProjectIndex } from './indexer';

const THUMB_VERSION = '19';
const VIEWPORT = { width: 560, height: 350 };
const MAX_CONCURRENT = Math.min(8, Math.max(1, Number(process.env.ECS_THUMB_CONCURRENCY || 4)));

interface ThumbJob {
  name: string;
  file: string;
  moduleUrl: string;
  hints: unknown[];
  propsInferred: boolean;
}

export type ThumbnailResult =
  | { status: 'ok'; buffer: Buffer; contentType: 'image/png'; cached: boolean }
  | { status: 'unavailable'; reason: string };

function unavailable(reason: string): ThumbnailResult {
  return { status: 'unavailable', reason };
}

function appDataDir(): string {
  if (process.env.ECS_APP_DATA) return process.env.ECS_APP_DATA;
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'EclipseComponentStudio');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'EclipseComponentStudio');
  return path.join(os.homedir(), '.local', 'share', 'eclipse-component-studio');
}

/**
 * Lazily renders real Eclipse components / scenarios in the preview harness with Playwright
 * Chromium and caches the card images. Component previews reuse a small pool of persistent
 * batch pages (one boot per worker, then one dynamic import + screenshot per component)
 * instead of navigating a fresh page for every card. Failed renders are negative-cached so
 * an unsupported component answers instantly after its first attempt.
 */
export class ThumbnailService {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly inflight = new Map<string, Promise<ThumbnailResult>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private launchError: string | null = null;
  private idlePages: Page[] = [];
  private pagesCreated = 0;
  private readonly pageWaiters: Array<() => void> = [];

  constructor(
    private readonly getIndex: () => ProjectIndex | null,
    private readonly previewBase: string,
  ) {}

  mode(): 'playwright' | 'unavailable' {
    if (this.launchError) return 'unavailable';
    try {
      return fs.existsSync(chromium.executablePath()) ? 'playwright' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  async shutdown(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    this.launching = null;
    this.idlePages = [];
    this.pagesCreated = 0;
    if (browser) await browser.close().catch(() => undefined);
  }

  private cacheFile(key: string): string {
    const dir = path.join(appDataDir(), 'thumbnails', `v${THUMB_VERSION}`);
    const hash = crypto.createHash('sha1').update(`${THUMB_VERSION}|${key}`).digest('hex').slice(0, 24);
    return path.join(dir, hash);
  }

  private async acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active += 1;
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    if (!this.launching) {
      this.launching = chromium
        .launch({ headless: true, args: ['--disable-gpu', '--disable-dev-shm-usage', '--disable-background-timer-throttling'] })
        .then((browser) => {
          this.browser = browser;
          this.launchError = null;
          browser.on('disconnected', () => {
            this.browser = null;
            this.idlePages = [];
            this.pagesCreated = 0;
          });
          return browser;
        })
        .catch((error: unknown) => {
          this.launchError = error instanceof Error ? error.message : String(error);
          throw error;
        })
        .finally(() => {
          this.launching = null;
        });
    }
    return this.launching;
  }

  private async createBatchPage(): Promise<Page> {
    const browser = await this.ensureBrowser();
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    page.on('pageerror', () => undefined);
    const ready = () =>
      page.waitForFunction(
        () => typeof (window as unknown as { __ecsThumbBatch?: unknown }).__ecsThumbBatch === 'function',
        undefined,
        { timeout: 12_000 },
      );
    try {
      await page.goto(`${this.previewBase}/?batch=1`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      try {
        await ready();
      } catch {
        // Vite's first dev request can hit a transient 504 while its optimizer starts;
        // one reload on the same page is enough to recover without failing the card.
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
        await ready();
      }
      return page;
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  }

  private async takePage(): Promise<Page> {
    for (;;) {
      const idle = this.idlePages.pop();
      if (idle) {
        if (!idle.isClosed()) return idle;
        this.pagesCreated = Math.max(0, this.pagesCreated - 1);
        continue;
      }
      if (this.pagesCreated < MAX_CONCURRENT) {
        this.pagesCreated += 1;
        try {
          return await this.createBatchPage();
        } catch (error) {
          this.pagesCreated = Math.max(0, this.pagesCreated - 1);
          throw error;
        }
      }
      await new Promise<void>((resolve) => this.pageWaiters.push(resolve));
    }
  }

  private giveBackPage(page: Page): void {
    if (page.isClosed()) {
      this.pagesCreated = Math.max(0, this.pagesCreated - 1);
    } else {
      this.idlePages.push(page);
    }
    const next = this.pageWaiters.shift();
    if (next) next();
  }

  private async withCache(cachePath: string, run: () => Promise<ThumbnailResult>): Promise<ThumbnailResult> {
    const pngPath = `${cachePath}.png`;
    const failPath = `${cachePath}.json`;
    if (fs.existsSync(pngPath)) {
      return { status: 'ok', buffer: fs.readFileSync(pngPath), contentType: 'image/png', cached: true };
    }
    if (fs.existsSync(failPath)) {
      try {
        const cached = JSON.parse(fs.readFileSync(failPath, 'utf8')) as { reason?: string };
        return unavailable(cached.reason || 'Component needs app context to render.');
      } catch {
        // Corrupt marker: fall through and re-render.
      }
    }
    const existing = this.inflight.get(cachePath);
    if (existing) return existing;
    const pending = (async (): Promise<ThumbnailResult> => {
      await this.acquire();
      try {
        const result = await run();
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        if (result.status === 'ok') {
          fs.writeFileSync(pngPath, result.buffer);
          fs.rmSync(failPath, { force: true });
        } else {
          fs.writeFileSync(failPath, JSON.stringify({ reason: result.reason }));
        }
        return result;
      } catch (error) {
        return unavailable(error instanceof Error ? error.message : String(error));
      } finally {
        this.release();
        this.inflight.delete(cachePath);
      }
    })();
    this.inflight.set(cachePath, pending);
    return pending;
  }

  private async renderComponentJob(job: ThumbJob): Promise<ThumbnailResult> {
    let page: Page | null = null;
    try {
      page = await this.takePage();
      const status = await page.evaluate(
        async (input) => {
          const batch = (window as unknown as { __ecsThumbBatch?: (job: ThumbJob) => Promise<string> }).__ecsThumbBatch;
          if (!batch) return 'error';
          return batch(input);
        },
        job,
      );
      if (status !== 'ready') {
        return unavailable(
          status === 'empty'
            ? 'Component rendered no inspectable elements with seeded props.'
            : 'Component needs app context to render.',
        );
      }
      // One compositor frame lets the fresh class/style state paint before capture.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      // Full-viewport capture keeps portals (dialogs, menus, select popups) in frame.
      const buffer = await page.screenshot({ type: 'png', animations: 'disabled' });
      return { status: 'ok', buffer, contentType: 'image/png', cached: false };
    } catch (error) {
      if (page && !page.isClosed()) await page.close().catch(() => undefined);
      page = null;
      return unavailable(error instanceof Error ? error.message : String(error));
    } finally {
      if (page) this.giveBackPage(page);
    }
  }

  private async renderScenario(url: string): Promise<ThumbnailResult> {
    const browser = await this.ensureBrowser();
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      const readySelector = '[data-ecs-thumb-stage], [data-ecs-source]';
      try {
        await page.locator(readySelector).first().waitFor({ timeout: 30_000 });
      } catch {
        // Vite's first cold compile can exceed one wait window; reload once on the
        // warmed server instead of caching a false negative for the scenario.
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 });
        await page.locator(readySelector).first().waitFor({ timeout: 30_000 });
      }
      const chartKind = await page
        .locator('[data-ecs-chart-preview]')
        .first()
        .getAttribute('data-ecs-chart-preview', { timeout: 1_000 })
        .catch(() => null);
      if (chartKind) {
        await page
          .waitForFunction(
            (kind) => {
              const host = document.querySelector('[data-ecs-chart-preview]');
              if (!host) return true;
              if (kind === 'plotly') {
                return (
                  Boolean(host.querySelector('[data-testid="chart-view-controls"]')) ||
                  Boolean(host.querySelector('.js-plotly-plot')) ||
                  /chart library is unavailable/i.test(host.textContent ?? '')
                );
              }
              if (kind === 'python' || kind === 'echarts' || kind === 'canvas') {
                const img = host.querySelector('img[data-testid="python-chart-image"]') as HTMLImageElement | null;
                const canvas = host.querySelector('canvas') as HTMLCanvasElement | null;
                return Boolean(
                  (img && img.complete && img.naturalWidth > 0) ||
                    (canvas && canvas.width > 0 && canvas.height > 0),
                );
              }
              return true;
            },
            chartKind,
            { timeout: 20_000 },
          )
          .catch(() => undefined);
        await page.waitForTimeout(chartKind === 'plotly' ? 320 : 220);
      } else {
        await page.waitForTimeout(350);
      }
      const buffer = await page.screenshot({ type: 'png', animations: 'disabled' });
      return { status: 'ok', buffer, contentType: 'image/png', cached: false };
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  async getComponent(file: string, name: string): Promise<ThumbnailResult> {
    const index = this.getIndex();
    if (!index) return unavailable('No Eclipse project is open.');
    const component = index.components.find((c) => c.file === file && c.name === name);
    if (!component) return unavailable(`Component ${name} was not found in ${file}.`);
    const moduleUrl = `/@fs/${index.siteRoot.replace(/\\/g, '/')}/${component.file}`;
    let sourceHash = index.summary.fingerprint;
    try {
      sourceHash = crypto
        .createHash('sha1')
        .update(fs.readFileSync(path.join(index.siteRoot, component.file)))
        .digest('hex')
        .slice(0, 16);
    } catch {
      // Fall back to the index fingerprint if the source cannot be read.
    }
    const hintKey = crypto
      .createHash('sha1')
      .update(JSON.stringify({ props: component.props ?? [], inferred: Boolean(component.propsInferred) }))
      .digest('hex')
      .slice(0, 10);
    const cachePath = this.cacheFile(`component|${component.file}|${component.name}|${sourceHash}|${hintKey}`);
    const job: ThumbJob = {
      name: component.name,
      file: component.file,
      moduleUrl,
      hints: component.props ?? [],
      propsInferred: Boolean(component.propsInferred),
    };
    return this.withCache(cachePath, () => this.renderComponentJob(job));
  }

  async getScenario(scenarioId: string): Promise<ThumbnailResult> {
    const index = this.getIndex();
    if (!index) return unavailable('No Eclipse project is open.');
    const url = `${this.previewBase}/?scenario=${encodeURIComponent(scenarioId)}&thumb=1`;
    // Scenarios are few and compose multiple Eclipse files; refresh them with the index.
    const cachePath = this.cacheFile(`scenario|${index.summary.fingerprint}|${scenarioId}`);
    return this.withCache(cachePath, () => this.renderScenario(url));
  }

  /** Cache directory for diagnostics. */
  cacheRoot(): string {
    return path.join(appDataDir(), 'thumbnails', `v${THUMB_VERSION}`);
  }
}
