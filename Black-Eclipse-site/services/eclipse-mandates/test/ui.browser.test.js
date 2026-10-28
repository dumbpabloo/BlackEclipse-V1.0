import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';
import { createHttpServer } from '../src/http.js';

const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const browserPath = BROWSERS.find((candidate) => existsSync(candidate));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(150);
  }
  throw new Error(`timeout waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 1;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      socket.close();
    },
  };
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'page evaluation failed');
  }
  return result.result.value;
}

test(
  'dashboard creates a proposal in a real browser',
  { skip: browserPath ? false : 'no supported browser installed', timeout: 90_000 },
  async (t) => {
    const db = openDatabase(':memory:');
    const service = createService({ db });
    const server = createHttpServer(service);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    const created = await fetch(`${base}/mandates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Browser mandate',
        automationLevel: 'propose_only',
        riskProfileId: 'balanced',
        assetAllowlist: ['BTC'],
        budget: {
          totalNotional: 100_000,
          perTradeCap: 50_000,
          dailyCap: 100_000,
          weeklyCap: 100_000,
          maxOpenPositions: 2,
        },
      }),
    }).then((response) => response.json());
    await fetch(`${base}/mandates/${created.id}/activate`, { method: 'POST' });

    const debugPort = 9300 + Math.floor(Math.random() * 500);
    const profileDir = mkdtempSync(join(tmpdir(), 'eclipse-browser-'));
    const child = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-extensions',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        base,
      ],
      { stdio: 'ignore' },
    );

    let client = null;
    t.after(async () => {
      if (client) client.close();
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {}
      await new Promise((resolve) => server.close(resolve));
      db.close();
      await delay(200);
      try {
        rmSync(profileDir, { recursive: true, force: true });
      } catch {}
    });

    const targets = await waitFor(
      async () => {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (!response.ok) return null;
        const list = await response.json();
        const page = list.find((target) => target.type === 'page' && target.url.startsWith(base));
        return page ?? null;
      },
      20_000,
      'browser page target',
    );

    client = await connect(targets.webSocketDebuggerUrl);
    await client.send('Runtime.enable');
    await client.send('Page.enable');

    await waitFor(
      async () =>
        evaluate(
          client,
          `(() => {
            const items = [...document.querySelectorAll('#mandateList .mandate')];
            return items.some((item) => item.textContent.includes('Browser mandate'));
          })()`,
        ),
      15_000,
      'mandate list to render',
    );

    await evaluate(
      client,
      `(() => {
        const item = [...document.querySelectorAll('#mandateList .mandate')]
          .find((node) => node.textContent.includes('Browser mandate'));
        item.click();
        return true;
      })()`,
    );

    await waitFor(
      async () =>
        evaluate(client, `document.querySelector('#detail h1')?.textContent === 'Browser mandate'`),
      10_000,
      'mandate detail to render',
    );

    await waitFor(
      async () => evaluate(client, `Boolean(document.querySelector('#proposalForm'))`),
      10_000,
      'proposal form to render',
    );

    await evaluate(
      client,
      `(() => {
        const form = document.querySelector('#proposalForm');
        const set = (name, value) => {
          const field = form.querySelector('[name="' + name + '"]');
          field.value = value;
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('symbol', 'BTC');
        set('side', 'buy');
        set('notional', '100');
        set('price', '1');
        set('rationale', 'browser test');
        form.querySelector('[data-preview]').click();
        return true;
      })()`,
    );

    await waitFor(
      async () =>
        evaluate(
          client,
          `document.querySelector('#previewResult')?.textContent.startsWith('Valid')`,
        ),
      10_000,
      'proposal preview to validate',
    );

    await evaluate(client, `document.querySelector('#proposalForm').requestSubmit(); true`);

    const proposals = await waitFor(
      async () => {
        const list = await fetch(`${base}/mandates/${created.id}/proposals`).then((response) =>
          response.json(),
        );
        return list.length === 1 ? list : null;
      },
      10_000,
      'proposal to be created',
    );
    assert.equal(proposals[0].status, 'pending');
    assert.equal(proposals[0].rationale, 'browser test');

    await waitFor(
      async () =>
        evaluate(
          client,
          `document.querySelector('#detail')?.textContent.includes('browser test')`,
        ),
      10_000,
      'proposal to appear in the inbox',
    );
  },
);
