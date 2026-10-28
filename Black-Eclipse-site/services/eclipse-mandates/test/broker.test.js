import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';
import { createExecutorRegistry, createWebhookExecutor } from '../src/executor.js';

async function startBroker(t, handler) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const payload = JSON.parse(body);
      requests.push({ headers: req.headers, payload });
      const result = handler(payload);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/orders`, requests };
}

function liveMandate(service, venue = 'live') {
  const mandate = service.createMandate({
    name: 'Live BTC',
    automationLevel: 'propose_only',
    riskProfileId: 'balanced',
    venue,
    assetAllowlist: ['BTC'],
    budget: {
      totalNotional: 100_000,
      perTradeCap: 50_000,
      dailyCap: 100_000,
      weeklyCap: 100_000,
      maxOpenPositions: 2,
    },
  });
  return service.activateMandate(mandate.id);
}

test('live venue executes through a broker webhook', async (t) => {
  const { url, requests } = await startBroker(t, (payload) => ({
    orderRef: `BRK-${payload.order.symbol}-1`,
    qty: Math.floor(payload.order.notional / payload.order.price),
    price: payload.order.price,
    fees: 12,
  }));
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const executors = createExecutorRegistry();
  executors.register('live', createWebhookExecutor({ url, token: 'top-secret' }));
  const service = createService({ db, executors });
  const mandate = liveMandate(service);

  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 20_000, price: 1_000 }],
  });
  const result = await service.approveProposal(proposal.id, { execute: true });

  assert.equal(result.proposal.status, 'executed');
  assert.equal(result.executions[0].orderRef, 'BRK-BTC-1');
  assert.equal(result.executions[0].fees, 12);
  assert.equal(result.executions[0].qty, 20);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].payload.order.symbol, 'BTC');
  assert.equal(requests[0].headers.authorization, 'Bearer top-secret');
  assert.equal(service.listPositions(mandate.id)[0].qty, 20);
});

test('broker rejections fail the proposal without recording fills', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(422, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'risk blocked at venue' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const rejectingUrl = `http://127.0.0.1:${server.address().port}/orders`;

  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const executors = createExecutorRegistry();
  executors.register('live', createWebhookExecutor({ url: rejectingUrl }));
  const service = createService({ db, executors });
  const mandate = liveMandate(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });

  await assert.rejects(() => service.approveProposal(proposal.id, { execute: true }), {
    code: 'broker_rejected',
  });
  assert.equal(service.getProposal(proposal.id).status, 'failed');
  assert.equal(service.listExecutions({ mandateId: mandate.id }).length, 0);
});

test('partial broker fills are recorded and counted against budget', async (t) => {
  const { url } = await startBroker(t, (payload) => ({
    orderRef: `PART-${payload.clientOrderId}`,
    qty: 5,
    price: 1_000,
    notional: 5_000,
    fees: 3,
    status: 'partial',
  }));
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const executors = createExecutorRegistry();
  executors.register('live', createWebhookExecutor({ url }));
  const service = createService({ db, executors });
  const mandate = liveMandate(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 20_000, price: 1_000 }],
  });
  const result = await service.approveProposal(proposal.id, { execute: true });

  assert.equal(result.executions[0].status, 'partial');
  assert.equal(result.executions[0].qty, 5);
  assert.equal(service.listPositions(mandate.id)[0].qty, 5);
  const snapshot = service.getSnapshot(mandate.id);
  assert.equal(snapshot.metrics.committedTotal, 5_003);
  assert.equal(snapshot.metrics.availableNotional, 94_997);
});

test('reconciliation recovers fills through the broker lookup', async (t) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/orders') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'filled',
          orderRef: 'LOOKUP-1',
          qty: 10,
          price: 1_000,
          notional: 10_000,
          fees: 5,
        }),
      );
      return;
    }
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ orderRef: 'unused', qty: 10, price: 1_000 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/orders`;

  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const executors = createExecutorRegistry();
  executors.register('live', createWebhookExecutor({ url, lookupUrl: url }));
  const service = createService({ db, executors });
  const mandate = liveMandate(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });
  await service.approveProposal(proposal.id);
  const old = new Date(Date.now() - 600_000).toISOString();
  db.prepare(`UPDATE proposals SET status = 'executing', created_at = ? WHERE id = ?`).run(old, proposal.id);

  const result = await service.reconcileStale({ olderThanMs: 60_000 });
  assert.equal(result.reconciled, 1);
  assert.equal(service.getProposal(proposal.id).status, 'executed');
  const position = service.listPositions(mandate.id)[0];
  assert.equal(position.qty, 10);
  assert.equal(service.listExecutions({ mandateId: mandate.id })[0].clientOrderId, `${proposal.id}-0`);
});

test('reconciliation leaves live executions pending without a lookup', async (t) => {
  const { url } = await startBroker(t, () => ({ orderRef: 'x', qty: 10, price: 1_000 }));
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const executors = createExecutorRegistry();
  executors.register('live', createWebhookExecutor({ url }));
  const service = createService({ db, executors });
  const mandate = liveMandate(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });
  await service.approveProposal(proposal.id);
  const old = new Date(Date.now() - 600_000).toISOString();
  db.prepare(`UPDATE proposals SET status = 'executing', created_at = ? WHERE id = ?`).run(old, proposal.id);

  const result = await service.reconcileStale({ olderThanMs: 60_000 });
  assert.equal(result.reconciled, 0);
  assert.equal(result.pending, 1);
  assert.equal(service.getProposal(proposal.id).status, 'executing');
});

test('unknown venues are rejected and the proposal fails', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = createService({ db, executors: createExecutorRegistry() });
  const mandate = liveMandate(service, 'nyse');

  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });
  await service.approveProposal(proposal.id);
  await assert.rejects(() => service.executeProposal(proposal.id), { code: 'unknown_venue' });
  assert.equal(service.getProposal(proposal.id).status, 'failed');
});

test('tracked drawdown auto-halts an active mandate', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = createService({ db });
  const mandate = liveMandate(service);

  const first = service.updateAccount(mandate.id, { equity: 100_000, cash: 100_000 });
  assert.equal(first.drawdownBps, 0);
  assert.equal(first.halted, false);

  const peak = service.updateAccount(mandate.id, { equity: 130_000, cash: 130_000 });
  assert.equal(peak.drawdownBps, 0);
  assert.equal(peak.account.peakEquity, 130_000);

  const breached = service.updateAccount(mandate.id, { equity: 100_000, cash: 100_000 });
  assert.equal(breached.drawdownBps, 2_307);
  assert.equal(breached.halted, true);
  assert.equal(breached.mandate.status, 'halted');
  assert.ok(service.listEvents(mandate.id).some((event) => event.type === 'mandate_halted'));

  await assert.rejects(
    () => service.createProposal({ mandateId: mandate.id, orders: [{ symbol: 'BTC', side: 'buy', notional: 1_000, price: 1_000 }] }),
    { code: 'mandate_not_active' },
  );

  service.acknowledgeMandate(mandate.id);
  await assert.rejects(
    () => service.createProposal({ mandateId: mandate.id, orders: [{ symbol: 'BTC', side: 'buy', notional: 1_000, price: 1_000 }] }),
    { code: 'risk_violation' },
  );
  assert.equal(service.getMandate(mandate.id).status, 'halted');
});

test('stored account is used for leverage checks', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = createService({ db });
  const mandate = service.createMandate({
    name: 'Leverage',
    automationLevel: 'propose_only',
    riskProfileId: 'conservative',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 50_000, perTradeCap: 10_000, dailyCap: 50_000, weeklyCap: 50_000, maxOpenPositions: 2 },
  });
  service.activateMandate(mandate.id);
  service.updateAccount(mandate.id, { equity: 5_000, cash: 100_000 });

  const preview = service.previewProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 }],
  });
  assert.equal(preview.ok, false);
  assert.ok(preview.violations.some((violation) => violation.code === 'leverage_exceeded'));
});
