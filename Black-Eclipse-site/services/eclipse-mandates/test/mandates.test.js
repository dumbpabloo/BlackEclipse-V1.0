import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';

const START = Date.parse('2026-01-01T00:00:00.000Z');

function setup(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let current = START;
  const clock = () => new Date(current);
  const service = createService({ db, clock });
  return {
    db,
    service,
    advance: (ms) => {
      current += ms;
    },
    now: () => new Date(current).toISOString(),
  };
}

function makeActive(service, overrides = {}) {
  const mandate = service.createMandate({
    name: 'Trend follower',
    automationLevel: 'propose_only',
    confirmAutonomy: true,
    riskProfileId: 'conservative',
    assetAllowlist: ['BTC'],
    budget: {
      totalNotional: 100_000,
      perTradeCap: 30_000,
      dailyCap: 60_000,
      weeklyCap: 100_000,
      maxOpenPositions: 3,
    },
    ...overrides,
  });
  return service.activateMandate(mandate.id);
}

const order = (notional = 10_000, extra = {}) => ({
  symbol: 'BTC',
  side: 'buy',
  notional,
  price: 1_000,
  ...extra,
});

test('mandate lifecycle enforces transitions', async (t) => {
  const { service, db } = setup(t);
  const mandate = service.createMandate({
    name: 'Core',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 100_000, maxOpenPositions: 2 },
  });
  assert.equal(mandate.status, 'draft');
  await assert.rejects(() => service.pauseMandate(mandate.id), { code: 'invalid_state' });

  const active = service.activateMandate(mandate.id);
  assert.equal(active.status, 'active');
  assert.throws(() => service.activateMandate(mandate.id), { code: 'invalid_state' });

  const paused = await service.pauseMandate(mandate.id, { reason: 'manual' });
  assert.equal(paused.status, 'paused');
  assert.equal(service.resumeMandate(mandate.id).status, 'active');

  const revoked = service.revokeMandate(mandate.id, { reason: 'done' });
  assert.equal(revoked.status, 'revoked');
  assert.throws(() => service.resumeMandate(mandate.id), { code: 'invalid_state' });

  const events = service.listEvents(mandate.id).map((e) => e.type);
  assert.ok(events.includes('mandate_created'));
  assert.ok(events.includes('mandate_activated'));
  assert.ok(events.includes('mandate_paused'));
  assert.ok(events.includes('mandate_resumed'));
  assert.ok(events.includes('mandate_revoked'));
});

test('activation requires an allowlist', (t) => {
  const { service } = setup(t);
  const mandate = service.createMandate({
    name: 'Empty',
    riskProfileId: 'balanced',
    assetAllowlist: [],
    budget: { totalNotional: 10_000 },
  });
  assert.throws(() => service.activateMandate(mandate.id), { code: 'invalid_state' });
});

test('risk engine rejects per-trade, allowlist and daily-cap breaches', (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);

  const perTrade = service.previewProposal({ mandateId: mandate.id, orders: [order(40_000)], account: null });
  assert.equal(perTrade.ok, false);
  assert.ok(perTrade.violations.some((v) => v.code === 'per_trade_cap_exceeded'));

  const symbol = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(1_000, { symbol: 'ETH' })],
  });
  assert.ok(symbol.violations.some((v) => v.code === 'symbol_not_allowed'));

  const daily = service.previewProposal({ mandateId: mandate.id, orders: [order(30_000), order(30_000)] });
  assert.ok(daily.violations.some((v) => v.code === 'daily_cap_exceeded'));
});

test('drawdown and leverage limits block proposals', (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);

  const drawdown = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(1_000)],
    account: { equity: 1_000_000, cash: 1_000_000, drawdownBps: 900 },
  });
  assert.ok(drawdown.violations.some((v) => v.code === 'drawdown_exceeded'));

  const leverage = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(10_000)],
    account: { equity: 5_000, cash: 1_000_000, drawdownBps: 0 },
  });
  assert.ok(leverage.violations.some((v) => v.code === 'leverage_exceeded'));
});

test('budget reservations prevent concurrent overspend', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service, {
    riskProfileId: 'aggressive',
    budget: {
      totalNotional: 100_000,
      perTradeCap: 60_000,
      dailyCap: 100_000,
      weeklyCap: 100_000,
      maxOpenPositions: 3,
    },
  });
  await service.createProposal({ mandateId: mandate.id, orders: [order(60_000)] });
  await assert.rejects(
    () => service.createProposal({ mandateId: mandate.id, orders: [order(60_000)] }),
    { code: 'risk_violation' },
  );
  const snapshot = service.getSnapshot(mandate.id);
  assert.equal(snapshot.metrics.reservedNotional, 60_000);
  assert.equal(snapshot.metrics.availableNotional, 40_000);
});

test('propose_only requires explicit approval and execution', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [order(10_000)],
    rationale: 'momentum entry',
  });
  assert.equal(proposal.status, 'pending');

  const approved = await service.approveProposal(proposal.id);
  assert.equal(approved.status, 'approved');
  assert.equal(service.listExecutions({ mandateId: mandate.id }).length, 0);

  const executed = await service.executeProposal(proposal.id);
  assert.equal(executed.proposal.status, 'executed');
  assert.equal(executed.executions.length, 1);
  assert.equal(executed.executions[0].qty, 10);

  const positions = service.listPositions(mandate.id);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].symbol, 'BTC');
  assert.equal(positions[0].qty, 10);
  assert.equal(positions[0].notional, 10_000);

  const snapshot = service.getSnapshot(mandate.id);
  assert.equal(snapshot.metrics.committedTotal, 10_010);
  assert.equal(snapshot.metrics.availableNotional, 89_990);
});

test('confirm_then_execute executes on approval', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service, { automationLevel: 'confirm_then_execute' });
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  assert.equal(proposal.status, 'pending');
  const result = await service.approveProposal(proposal.id);
  assert.equal(result.proposal.status, 'executed');
  assert.equal(result.executions.length, 1);
});

test('autonomous mandates execute immediately', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service, { automationLevel: 'autonomous' });
  const result = await service.runAutopilot({ mandateId: mandate.id, orders: [order(5_000)] });
  assert.equal(result.autoExecuted, true);
  assert.equal(result.proposal.status, 'executed');
});

test('pause cancels open proposals', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  await service.pauseMandate(mandate.id);
  assert.equal(service.getProposal(proposal.id).status, 'cancelled');
  await assert.rejects(() => service.approveProposal(proposal.id), { code: 'invalid_state' });
});

test('paused mandates block new proposals and executions', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service, { automationLevel: 'confirm_then_execute' });
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  await service.pauseMandate(mandate.id);
  await assert.rejects(
    () => service.createProposal({ mandateId: mandate.id, orders: [order(1_000)] }),
    { code: 'mandate_not_active' },
  );
  await assert.rejects(() => service.executeProposal(proposal.id), { code: 'invalid_state' });
});

test('stale proposals expire', async (t) => {
  const { service, advance } = setup(t);
  const mandate = makeActive(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [order(5_000)],
    ttl: 1_000,
  });
  advance(2_000);
  await assert.rejects(() => service.approveProposal(proposal.id), { code: 'proposal_expired' });
  assert.equal(service.getProposal(proposal.id).status, 'expired');
});

test('expireStale sweeps pending proposals', async (t) => {
  const { service, advance } = setup(t);
  const mandate = makeActive(service);
  await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)], ttl: 1_000 });
  advance(2_000);
  assert.equal(service.expireStale(), 1);
  assert.equal(service.listProposals({ mandateId: mandate.id, status: 'expired' }).length, 1);
});

test('updating a mandate bumps version and cancels open proposals', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  const updated = service.updateMandate(mandate.id, {
    budget: { totalNotional: 200_000, perTradeCap: 50_000, dailyCap: 100_000, weeklyCap: 200_000, maxOpenPositions: 5 },
  });
  assert.equal(updated.version, mandate.version + 1);
  assert.equal(service.getProposal(proposal.id).status, 'cancelled');
});

test('halt and acknowledge control risk breaches', (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const halted = service.haltMandate(mandate.id, { reason: 'drawdown' });
  assert.equal(halted.status, 'halted');
  assert.throws(() => service.resumeMandate(mandate.id), { code: 'invalid_state' });
  assert.equal(service.acknowledgeMandate(mandate.id, { note: 'reviewed' }).status, 'active');
});

test('sells reduce positions', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const buy = await service.createProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  await service.approveProposal(buy.id, { execute: true });
  const sell = await service.createProposal({
    mandateId: mandate.id,
    orders: [order(5_000, { side: 'sell' })],
  });
  await service.approveProposal(sell.id, { execute: true });
  const positions = service.listPositions(mandate.id);
  assert.equal(positions[0].qty, 5);
  assert.equal(positions[0].notional, 5_000);
});

test('paper executor rejects dust orders', async (t) => {
  const { service } = setup(t);
  const mandate = makeActive(service);
  const proposal = await service.createProposal({
    mandateId: mandate.id,
    orders: [order(500, { price: 1_000_000 })],
  });
  await service.approveProposal(proposal.id);
  await assert.rejects(() => service.executeProposal(proposal.id), { code: 'order_too_small' });
  assert.equal(service.getProposal(proposal.id).status, 'failed');
});

test('risk profiles can be created with overrides', (t) => {
  const { service } = setup(t);
  const profile = service.riskProfiles.create({
    name: 'Tight',
    preset: 'balanced',
    overrides: { maxDrawdownBps: 200, perTradeCap: 5_000 },
  });
  assert.equal(profile.maxDrawdownBps, 200);
  assert.equal(profile.perTradeCap, 5_000);
  assert.equal(profile.dailyCap, service.riskProfiles.get('balanced').dailyCap);
});
