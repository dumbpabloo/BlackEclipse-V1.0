import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';
import { createHttpServer } from '../src/http.js';

test('http api requires a bearer token when configured', async (t) => {
  const db = openDatabase(':memory:');
  const service = createService({ db });
  const server = createHttpServer(service, { token: 'sekret' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          db.close();
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);

  const denied = await fetch(`${base}/mandates`);
  assert.equal(denied.status, 401);

  const allowed = await fetch(`${base}/mandates`, { headers: { authorization: 'Bearer sekret' } });
  assert.equal(allowed.status, 200);

  const metricsDenied = await fetch(`${base}/metrics`);
  assert.equal(metricsDenied.status, 401);
  const metrics = await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer sekret' } });
  assert.equal(metrics.status, 200);
  assert.match(await metrics.text(), /eclipse_executions_total/);
});

test('http api rate limits requests', async (t) => {
  const db = openDatabase(':memory:');
  const service = createService({ db });
  const server = createHttpServer(service, { rateLimitPerMinute: 1 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          db.close();
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/health`)).status, 429);
});

test('http idempotency-key replays the first response', async (t) => {
  const db = openDatabase(':memory:');
  const service = createService({ db });
  const server = createHttpServer(service);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          db.close();
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  const payload = {
    name: 'Idem',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 10_000 },
  };
  const send = () =>
    fetch(`${base}/mandates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'create-1' },
      body: JSON.stringify(payload),
    }).then((res) => res.json());

  const first = await send();
  const second = await send();
  assert.equal(first.id, second.id);
  assert.equal(service.listMandates().length, 1);
});

test('http api drives a mandate end to end', async (t) => {
  const db = openDatabase(':memory:');
  const service = createService({ db });
  const server = createHttpServer(service);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          db.close();
          resolve();
        }),
      ),
  );

  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const created = await call('POST', '/mandates', {
    name: 'HTTP mandate',
    automationLevel: 'propose_only',
    riskProfileId: 'conservative',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 50_000, perTradeCap: 10_000, dailyCap: 30_000, weeklyCap: 50_000, maxOpenPositions: 2 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.status, 'draft');
  const id = created.body.id;

  const activated = await call('POST', `/mandates/${id}/activate`);
  assert.equal(activated.body.status, 'active');

  const proposal = await call('POST', `/mandates/${id}/proposals`, {
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
    rationale: 'breakout',
  });
  assert.equal(proposal.status, 201);
  assert.equal(proposal.body.status, 'pending');

  const preview = await call('POST', `/mandates/${id}/proposals/preview`, {
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });
  assert.equal(preview.body.ok, true);

  const approved = await call('POST', `/proposals/${proposal.body.id}/approve`);
  assert.equal(approved.body.status, 'approved');

  const executed = await call('POST', `/proposals/${proposal.body.id}/execute`);
  assert.equal(executed.body.proposal.status, 'executed');
  assert.equal(executed.body.executions.length, 1);

  const snapshot = await call('GET', `/mandates/${id}/snapshot`);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.metrics.committedTotal, 10_010);
  assert.equal(snapshot.body.positions[0].qty, 10);

  const accountUpdate = await call('POST', `/mandates/${id}/account`, { equity: 100_000, cash: 100_000 });
  assert.equal(accountUpdate.status, 201);
  assert.equal(accountUpdate.body.drawdownBps, 0);
  assert.equal(accountUpdate.body.halted, false);
  const account = await call('GET', `/mandates/${id}/account`);
  assert.equal(account.body.equity, 100_000);
  assert.equal(account.body.peakEquity, 100_000);

  const rejectedOrder = await call('POST', `/mandates/${id}/proposals`, {
    orders: [{ symbol: 'ETH', side: 'buy', notional: 1_000, price: 1_000 }],
  });
  assert.equal(rejectedOrder.status, 422);
  assert.equal(rejectedOrder.body.error.code, 'risk_violation');

  const health = await call('GET', '/health');
  assert.equal(health.body.ok, true);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /Eclipse/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/);

  const script = await fetch(`${base}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);

  const missing = await fetch(`${base}/nope`);
  assert.equal(missing.status, 404);

  const stats = await fetch(`${base}/stats`).then((response) => response.json());
  assert.equal(stats.mandates.active, 1);
  const metrics = await fetch(`${base}/metrics`);
  assert.equal(metrics.status, 200);
  assert.match(await metrics.text(), /eclipse_mandates\{status="active"\} 1/);
});
