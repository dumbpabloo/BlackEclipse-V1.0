import { mkdirSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createService } from './service.js';
import { createHttpServer } from './http.js';
import { startScheduler } from './scheduler.js';
import { createExecutorRegistry, createWebhookExecutor, createBinanceSpotExecutor } from './executor.js';
import { createPlanner } from './planner.js';

function log(level, message, fields = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields });
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const dbPath = process.env.ECLIPSE_DB || resolve(root, 'data', 'eclipse.db');
const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const apiToken = process.env.ECLIPSE_API_TOKEN || '';
const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(host);

if (!isLoopback && !apiToken) {
  log('error', 'refusing to bind a non-loopback interface without ECLIPSE_API_TOKEN', { host, port });
  process.exit(1);
}

mkdirSync(dirname(dbPath), { recursive: true });

const ALERT_TYPES = new Set([
  'mandate_halted',
  'mandate_paused',
  'mandate_revoked',
  'flatten_requested',
  'flatten_failed',
  'stop_loss_triggered',
  'proposal_failed',
  'proposal_reconciled',
]);
const webhook = process.env.ECLIPSE_ALERT_WEBHOOK || '';
const alertSecret = process.env.ECLIPSE_ALERT_SECRET || '';

async function postAlert(line) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const headers = { 'content-type': 'application/json' };
      if (alertSecret) {
        headers['x-eclipse-signature'] = `sha256=${createHmac('sha256', alertSecret)
          .update(line)
          .digest('hex')}`;
      }
      const response = await fetch(webhook, { method: 'POST', headers, body: line });
      if (response.ok || response.status < 500) return;
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250 * 2 ** attempt));
  }
}

function notify(event) {
  if (!ALERT_TYPES.has(event.type)) return;
  const line = JSON.stringify({
    ts: event.ts,
    type: event.type,
    mandateId: event.mandateId,
    payload: event.payload,
  });
  log('warn', 'alert', { event: JSON.parse(line) });
  if (webhook) postAlert(line).catch(() => {});
}

const db = openDatabase(dbPath);
const executors = createExecutorRegistry();
const brokerUrl = process.env.ECLIPSE_BROKER_URL || '';
if (brokerUrl) {
  const venue = process.env.ECLIPSE_BROKER_VENUE || 'live';
  executors.register(
    venue,
    createWebhookExecutor({
      url: brokerUrl,
      token: process.env.ECLIPSE_BROKER_TOKEN || '',
      secret: process.env.ECLIPSE_BROKER_SECRET || '',
      lookupUrl: process.env.ECLIPSE_BROKER_LOOKUP_URL || '',
      venue,
    }),
  );
}
if (process.env.ECLIPSE_BINANCE_KEY && process.env.ECLIPSE_BINANCE_SECRET) {
  const venue = process.env.ECLIPSE_BINANCE_VENUE || 'binance';
  executors.register(
    venue,
    createBinanceSpotExecutor({
      apiKey: process.env.ECLIPSE_BINANCE_KEY,
      apiSecret: process.env.ECLIPSE_BINANCE_SECRET,
      baseUrl: process.env.ECLIPSE_BINANCE_URL || 'https://api.binance.com',
      quoteAsset: process.env.ECLIPSE_BINANCE_QUOTE || 'USDT',
      venue,
    }),
  );
}

const service = createService({
  db,
  executors,
  onEvent: notify,
  globalExposureCap: Number(process.env.ECLIPSE_GLOBAL_EXPOSURE_CAP || 0),
  requireQuotes: process.env.ECLIPSE_REQUIRE_QUOTES === '1',
  maxQuoteAgeMs: Number(process.env.ECLIPSE_MAX_QUOTE_AGE_MS || 60_000),
});

const server = createHttpServer(service, {
  token: apiToken,
  rateLimitPerMinute: Number(process.env.ECLIPSE_RATE_LIMIT || 0),
  corsOrigin: process.env.ECLIPSE_CORS_ORIGIN || '',
});

const planner = createPlanner(process.env.ECLIPSE_PLANNER || '', {
  lookback: Number(process.env.ECLIPSE_PLANNER_LOOKBACK || 20),
  thresholdBps: Number(process.env.ECLIPSE_PLANNER_THRESHOLD_BPS || 100),
  tradeFractionBps: Number(process.env.ECLIPSE_PLANNER_TRADE_BPS || 2500),
});

const scheduler = startScheduler(service, {
  intervalMs: Number(process.env.ECLIPSE_TICK_MS || 15_000),
  staleExecutionMs: Number(process.env.ECLIPSE_STALE_EXECUTION_MS || 300_000),
  pruneIntervalMs: Number(process.env.ECLIPSE_PRUNE_INTERVAL_MS || 3_600_000),
  pruneOptions: {
    pricesOlderThanMs: Number(process.env.ECLIPSE_PRICE_RETENTION_MS || 7 * 86_400_000),
    idempotencyOlderThanMs: Number(process.env.ECLIPSE_IDEMPOTENCY_RETENTION_MS || 7 * 86_400_000),
    eventsOlderThanMs: Number(process.env.ECLIPSE_EVENT_RETENTION_MS || 0),
  },
  planner,
  onTick: ({ expired, reconciled, pending, pruned, planned, errors, error }) => {
    if (error) {
      log('error', 'scheduler error', { error });
      return;
    }
    if (expired > 0) log('info', 'scheduler expired proposals', { expired });
    if (reconciled > 0) log('info', 'scheduler reconciled proposals', { reconciled });
    if (pending > 0) log('warn', 'scheduler left proposals pending reconciliation', { pending });
    if (pruned > 0) log('info', 'scheduler pruned rows', { pruned });
    if (planned > 0) log('info', 'scheduler planned proposals', { planned });
    if (errors > 0) log('warn', 'scheduler skipped mandates', { errors });
  },
});

server.listen(port, host, () => {
  log('info', 'eclipse-mandates listening', {
    url: `http://${host}:${port}`,
    database: dbPath,
    venues: executors.list(),
    planner: planner ? 'momentum' : 'off',
    auth: apiToken ? 'token' : 'loopback-only',
  });
  if (webhook) log('info', 'alert webhook configured', { url: webhook });
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', 'shutting down', { signal });
  scheduler.stop();
  await new Promise((resolveClose) => server.close(resolveClose));
  const drainMs = Number(process.env.ECLIPSE_DRAIN_MS || 15_000);
  const deadline = Date.now() + drainMs;
  while (service.countExecuting() > 0 && Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  if (service.countExecuting() > 0) {
    log('error', 'shutdown timed out with in-flight executions', { executing: service.countExecuting() });
  }
  db.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
