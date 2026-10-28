import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.js';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

function securityHeaders(res, { html = false } = {}) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  if (html) res.setHeader('content-security-policy', CSP);
}

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const STATIC_ROUTES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
]);

function compile(pattern) {
  const keys = [];
  const source = pattern.replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${source}$`), keys };
}

function readJson(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new AppError('payload_too_large', 'request body is too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AppError('invalid_json', 'request body must be valid JSON', 400));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  securityHeaders(res);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, status, type, body) {
  securityHeaders(res);
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function sendStatic(res, entry) {
  try {
    const body = await readFile(join(publicDir, entry.file));
    securityHeaders(res, { html: entry.type.startsWith('text/html') });
    res.writeHead(200, {
      'content-type': entry.type,
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

export function createHttpServer(
  service,
  { maxBodyBytes = 1_000_000, token = '', rateLimitPerMinute = 0, corsOrigin = '' } = {},
) {
  const routes = [];
  const buckets = new Map();
  const route = (method, pattern, handler) => {
    routes.push({ method, ...compile(pattern), handler });
  };

  function rateLimited(key) {
    if (!rateLimitPerMinute) return false;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.reset <= now) {
      bucket = { count: 0, reset: now + 60_000 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    return bucket.count > rateLimitPerMinute;
  }

  route('GET', '/health', () => {
    let ok = true;
    try {
      service.stats();
    } catch {
      ok = false;
    }
    return {
      ok,
      service: 'eclipse-mandates',
      time: new Date().toISOString(),
      executing: ok ? service.countExecuting() : null,
    };
  });
  route('GET', '/stats', () => service.stats());

  route('GET', '/risk-profiles', () => service.riskProfiles.list());
  route('POST', '/risk-profiles', (_ctx, _params, body) => service.riskProfiles.create(body));
  route('GET', '/venues', () => service.venues());

  route('GET', '/mandates', (_ctx, _params, _body, query) =>
    service.listMandates({ status: query.get('status') ?? undefined }),
  );
  route('POST', '/mandates', (_ctx, _params, body) => service.createMandate(body));
  route('GET', '/mandates/:id', (_ctx, params) => service.getMandate(params.id));
  route('PATCH', '/mandates/:id', (_ctx, params, body) => service.updateMandate(params.id, body));
  route('POST', '/mandates/:id/activate', (_ctx, params) => service.activateMandate(params.id));
  route('POST', '/mandates/:id/pause', (_ctx, params, body) => service.pauseMandate(params.id, body));
  route('POST', '/mandates/:id/resume', (_ctx, params, body) => service.resumeMandate(params.id, body));
  route('POST', '/mandates/:id/halt', (_ctx, params, body) => service.haltMandate(params.id, body));
  route('POST', '/mandates/:id/acknowledge', (_ctx, params, body) => service.acknowledgeMandate(params.id, body));
  route('POST', '/mandates/:id/revoke', (_ctx, params, body) => service.revokeMandate(params.id, body));
  route('GET', '/mandates/:id/proposals', (_ctx, params, _body, query) =>
    service.listProposals({
      mandateId: params.id,
      status: query.get('status') ?? undefined,
      limit: Number(query.get('limit')) || undefined,
    }),
  );
  route('POST', '/mandates/:id/proposals', (_ctx, params, body) =>
    service.createProposal({ ...body, mandateId: params.id }),
  );
  route('POST', '/mandates/:id/proposals/preview', (_ctx, params, body) =>
    service.previewProposal({ ...body, mandateId: params.id }),
  );
  route('POST', '/mandates/:id/autopilot', (_ctx, params, body) =>
    service.runAutopilot({ ...body, mandateId: params.id }),
  );
  route('GET', '/mandates/:id/snapshot', (_ctx, params) => service.getSnapshot(params.id));
  route('GET', '/mandates/:id/account', (_ctx, params) => service.getAccount(params.id));
  route('POST', '/mandates/:id/account', (_ctx, params, body) => service.updateAccount(params.id, body));
  route('GET', '/mandates/:id/events', (_ctx, params, _body, query) =>
    service.listEvents(params.id, Number(query.get('limit')) || 100),
  );
  route('GET', '/mandates/:id/executions', (_ctx, params, _body, query) =>
    service.listExecutions({ mandateId: params.id, limit: Number(query.get('limit')) || 50 }),
  );
  route('GET', '/mandates/:id/ledger', (_ctx, params, _body, query) =>
    service.getLedger(params.id, Number(query.get('limit')) || 100),
  );
  route('POST', '/mandates/:id/flatten', (_ctx, params, body) =>
    service.pauseMandate(params.id, { ...body, flatten: true }),
  );

  route('POST', '/kill-switch', (_ctx, _params, body) => service.haltAll(body));
  route('POST', '/reconcile', (_ctx, _params, body) => service.reconcileStale(body));
  route('POST', '/market/prices', (_ctx, _params, body) =>
    service.recordPrice(body.symbol, body.price, body.ts),
  );
  route('GET', '/market/prices/:symbol', (_ctx, params, _body, query) => {
    if (query.get('history')) {
      return service.getPriceHistory(params.symbol, Number(query.get('limit')) || 50);
    }
    return service.getPrice(params.symbol);
  });
  route('POST', '/market/quotes', (_ctx, _params, body) => service.recordQuote(body.symbol, body));
  route('GET', '/market/quotes/:symbol', (_ctx, params) => service.getQuote(params.symbol));

  route('GET', '/proposals', (_ctx, _params, _body, query) =>
    service.listProposals({
      mandateId: query.get('mandateId') ?? undefined,
      status: query.get('status') ?? undefined,
      limit: Number(query.get('limit')) || undefined,
    }),
  );
  route('GET', '/proposals/:id', (_ctx, params) => service.getProposal(params.id));
  route('POST', '/proposals/:id/approve', (_ctx, params, body) => service.approveProposal(params.id, body));
  route('POST', '/proposals/:id/reject', (_ctx, params, body) => service.rejectProposal(params.id, body));
  route('POST', '/proposals/:id/execute', (_ctx, params) => service.executeProposal(params.id));

  route('POST', '/autopilot/expire', () => ({ expired: service.expireStale() }));

  return createServer(async (req, res) => {
    res.setHeader('x-request-id', String(req.headers['x-request-id'] || randomUUID()));
    if (corsOrigin) {
      res.setHeader('access-control-allow-origin', corsOrigin);
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-allow-headers', 'content-type,authorization,idempotency-key,x-request-id');
      res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      send(res, 204, {});
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && STATIC_ROUTES.has(url.pathname)) {
      await sendStatic(res, STATIC_ROUTES.get(url.pathname));
      return;
    }
    const client = req.socket.remoteAddress || 'unknown';
    if (rateLimited(client)) {
      send(res, 429, { error: { code: 'rate_limited', message: 'too many requests' } });
      return;
    }
    if (token && url.pathname !== '/health') {
      if (req.headers.authorization !== `Bearer ${token}`) {
        send(res, 401, { error: { code: 'unauthorized', message: 'missing or invalid bearer token' } });
        return;
      }
    }
    if (req.method === 'GET' && url.pathname === '/metrics') {
      const stats = service.stats();
      const lines = ['# HELP eclipse_mandates Mandates by status', '# TYPE eclipse_mandates gauge'];
      for (const [status, count] of Object.entries(stats.mandates)) {
        lines.push(`eclipse_mandates{status="${status}"} ${count}`);
      }
      lines.push('# HELP eclipse_proposals Proposals by status', '# TYPE eclipse_proposals gauge');
      for (const [status, count] of Object.entries(stats.proposals)) {
        lines.push(`eclipse_proposals{status="${status}"} ${count}`);
      }
      lines.push('# TYPE eclipse_executions_total counter');
      lines.push(`eclipse_executions_total ${stats.executions}`);
      lines.push('# TYPE eclipse_executing gauge');
      lines.push(`eclipse_executing ${stats.executing}`);
      lines.push('# TYPE eclipse_ledger_entries gauge');
      lines.push(`eclipse_ledger_entries ${stats.ledgerEntries}`);
      lines.push('# TYPE eclipse_market_prices gauge');
      lines.push(`eclipse_market_prices ${stats.prices}`);
      sendText(res, 200, 'text/plain; version=0.0.4; charset=utf-8', `${lines.join('\n')}\n`);
      return;
    }
    const match = routes.find((r) => r.method === req.method && r.regex.test(url.pathname));
    if (!match) {
      send(res, 404, { error: { code: 'not_found', message: 'route not found' } });
      return;
    }
    const params = {};
    const values = match.regex.exec(url.pathname).slice(1);
    match.keys.forEach((key, index) => {
      params[key] = decodeURIComponent(values[index]);
    });
    try {
      const body = req.method === 'GET' ? {} : await readJson(req, maxBodyBytes);
      const invoke = () => match.handler({ req, res }, params, body, url.searchParams);
      const key = req.headers['idempotency-key'];
      const result = key ? await service.idempotent(String(key), invoke) : await invoke();
      const status = req.method === 'POST' ? 201 : 200;
      send(res, result === undefined ? 200 : status, result === undefined ? { ok: true } : result);
    } catch (error) {
      if (error instanceof AppError) {
        send(res, error.status, { error: { code: error.code, message: error.message, details: error.details } });
        return;
      }
      send(res, 500, { error: { code: 'internal_error', message: error.message } });
    }
  });
}
