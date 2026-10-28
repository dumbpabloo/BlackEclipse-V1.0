import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';
import { startScheduler } from '../src/scheduler.js';

const START = Date.parse('2026-02-01T00:00:00.000Z');

function setup(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let current = START;
  const service = createService({ db, clock: () => new Date(current) });
  return {
    service,
    advance: (ms) => {
      current += ms;
    },
  };
}

function activeMandate(service) {
  const mandate = service.createMandate({
    name: 'Replay',
    automationLevel: 'propose_only',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: {
      totalNotional: 200_000,
      perTradeCap: 50_000,
      dailyCap: 100_000,
      weeklyCap: 200_000,
      maxOpenPositions: 2,
    },
  });
  return service.activateMandate(mandate.id);
}

const order = (notional, side = 'buy') => ({ symbol: 'BTC', side, notional, price: 1_000 });

test('replay: entry, partial exit, then drawdown blocks new risk', async (t) => {
  const { service } = setup(t);
  const mandate = activeMandate(service);

  const entry = await service.createProposal({ mandateId: mandate.id, orders: [order(50_000)], rationale: 'entry' });
  await service.approveProposal(entry.id, { execute: true });

  const exit = await service.createProposal({ mandateId: mandate.id, orders: [order(20_000, 'sell')], rationale: 'trim' });
  await service.approveProposal(exit.id, { execute: true });

  let snapshot = service.getSnapshot(mandate.id);
  assert.equal(snapshot.positions[0].qty, 30);
  assert.equal(snapshot.positions[0].notional, 30_000);
  assert.equal(snapshot.metrics.committedTotal, 50_050);
  assert.equal(snapshot.metrics.availableNotional, 149_950);

  const blocked = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(10_000)],
    account: { equity: 100_000, cash: 100_000, drawdownBps: 1_500 },
  });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.violations.some((violation) => violation.code === 'drawdown_exceeded'));

  const events = service.listEvents(mandate.id).map((event) => event.type);
  assert.equal(events.filter((type) => type === 'proposal_executed').length, 2);

  const halted = service.haltMandate(mandate.id, { reason: 'drawdown 15%' });
  assert.equal(halted.status, 'halted');
  snapshot = service.getSnapshot(mandate.id);
  assert.ok(snapshot.events.some((event) => event.type === 'mandate_halted'));
});

test('scheduler expires stale proposals on each tick', async (t) => {
  const { service, advance } = setup(t);
  const mandate = activeMandate(service);
  await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)], ttl: 1_000 });
  advance(2_000);

  const scheduler = startScheduler(service, { intervalMs: 1_000_000 });
  t.after(() => scheduler.stop());

  assert.deepEqual(await scheduler.tick(), {
    expired: 1,
    reconciled: 0,
    pending: 0,
    pruned: 0,
    planned: 0,
    errors: 0,
  });
  assert.equal(service.listProposals({ mandateId: mandate.id, status: 'expired' }).length, 1);
  assert.deepEqual(await scheduler.tick(), {
    expired: 0,
    reconciled: 0,
    pending: 0,
    pruned: 0,
    planned: 0,
    errors: 0,
  });
});

test('event hook fires for state changes', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const seen = [];
  const service = createService({ db, onEvent: (event) => seen.push(event.type) });
  const mandate = service.createMandate({
    name: 'Hooked',
    riskProfileId: 'balanced',
    confirmAutonomy: true,
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 20_000 },
  });
  service.activateMandate(mandate.id);
  service.pauseMandate(mandate.id);
  assert.ok(seen.includes('mandate_created'));
  assert.ok(seen.includes('mandate_activated'));
  assert.ok(seen.includes('mandate_paused'));
});
