import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { createService } from '../src/service.js';
import { startScheduler } from '../src/scheduler.js';
import { createMomentumPlanner } from '../src/planner.js';

const START = Date.parse('2026-03-01T00:00:00.000Z');

function setup(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  let current = START;
  const service = createService({ db, clock: () => new Date(current) });
  return {
    db,
    service,
    advance: (ms) => {
      current += ms;
    },
  };
}

function active(service, overrides = {}) {
  const mandate = service.createMandate({
    name: 'Feature',
    automationLevel: 'propose_only',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: {
      totalNotional: 200_000,
      perTradeCap: 50_000,
      dailyCap: 150_000,
      weeklyCap: 200_000,
      maxOpenPositions: 3,
    },
    ...overrides,
  });
  return service.activateMandate(mandate.id);
}

const order = (notional, extra = {}) => ({ symbol: 'BTC', side: 'buy', notional, price: 1_000, ...extra });

test('autonomous mandates require explicit acknowledgement', (t) => {
  const { service } = setup(t);
  assert.throws(
    () =>
      service.createMandate({
        name: 'Unsafe',
        automationLevel: 'autonomous',
        riskProfileId: 'balanced',
        assetAllowlist: ['BTC'],
        budget: { totalNotional: 10_000 },
      }),
    { code: 'autonomy_not_confirmed' },
  );
  const ok = service.createMandate({
    name: 'Safe',
    automationLevel: 'autonomous',
    confirmAutonomy: true,
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 10_000 },
  });
  assert.equal(ok.automationLevel, 'autonomous');
});

test('per-position percentage cap is enforced', (t) => {
  const { service } = setup(t);
  const mandate = active(service);
  service.updateAccount(mandate.id, { equity: 100_000, cash: 100_000 });
  const preview = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(20_000)],
  });
  assert.equal(preview.ok, false);
  assert.ok(preview.violations.some((violation) => violation.code === 'max_position_exceeded'));
});

test('sell orders do not consume buy budget or the per-trade cap', async (t) => {
  const { service } = setup(t);
  const mandate = active(service);
  for (let i = 0; i < 2; i += 1) {
    const buy = await service.createProposal({ mandateId: mandate.id, orders: [order(50_000)] });
    await service.approveProposal(buy.id, { execute: true });
  }
  const position = service.listPositions(mandate.id)[0];
  assert.equal(position.qty, 100);

  const exit = await service.createProposal({
    mandateId: mandate.id,
    orders: [order(position.qty * position.markPrice, { side: 'sell' })],
  });
  assert.equal(exit.reservedNotional, 0);
  await service.approveProposal(exit.id, { execute: true });

  const snapshot = service.getSnapshot(mandate.id);
  assert.equal(snapshot.positions.length, 0);
  assert.equal(snapshot.metrics.committedTotal, 100_100);
  assert.equal(snapshot.metrics.availableNotional, 99_900);
});

test('stop-loss halts a mandate when mark price breaches the profile', async (t2) => {
  const { service } = setup(t2);
  const mandate = active(service);
  service.updateAccount(mandate.id, { equity: 100_000, cash: 100_000 });
  const buy = await service.createProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  await service.approveProposal(buy.id, { execute: true });

  const result = service.recordPrice('BTC', 900);
  assert.equal(result.halted.length, 1);
  assert.equal(service.getMandate(mandate.id).status, 'halted');
  assert.ok(service.listEvents(mandate.id).some((event) => event.type === 'stop_loss_triggered'));
});

test('flatten on pause liquidates open positions', async (t) => {
  const { service } = setup(t);
  const mandate = active(service);
  const buy = await service.createProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  await service.approveProposal(buy.id, { execute: true });

  const paused = await service.pauseMandate(mandate.id, { flatten: true, reason: 'manual' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.flatten.executions, 1);
  assert.equal(service.listPositions(mandate.id).length, 0);
  assert.equal(service.listExecutions({ mandateId: mandate.id }).length, 2);
});

test('global kill switch halts every live mandate', (t) => {
  const { service } = setup(t);
  const a = active(service, { name: 'A' });
  const b = active(service, { name: 'B' });
  const result = service.haltAll({ reason: 'drill' });
  assert.equal(result.count, 2);
  assert.equal(service.getMandate(a.id).status, 'halted');
  assert.equal(service.getMandate(b.id).status, 'halted');
});

test('idempotent keys dedupe side effects', async (t) => {
  const { service } = setup(t);
  let calls = 0;
  const first = await service.idempotent('key-1', async () => {
    calls += 1;
    return { value: 42 };
  });
  const second = await service.idempotent('key-1', async () => {
    calls += 1;
    return { value: 99 };
  });
  assert.deepEqual(first, { value: 42 });
  assert.deepEqual(second, { value: 42 });
  assert.equal(calls, 1);
});

test('budget ledger records reserve and commit', async (t) => {
  const { service } = setup(t);
  const mandate = active(service);
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  await service.approveProposal(proposal.id, { execute: true });
  const kinds = service.getLedger(mandate.id).map((entry) => entry.kind);
  assert.ok(kinds.includes('reserve'));
  assert.ok(kinds.includes('commit'));
  const reserved = service.getLedger(mandate.id).find((entry) => entry.kind === 'reserve');
  assert.equal(reserved.amount, 10_000);
});

test('momentum planner drives scheduled autopilot', async (t) => {
  const { service, advance } = setup(t);
  const mandate = active(service, {
    automationLevel: 'autonomous',
    confirmAutonomy: true,
    riskProfileId: 'conservative',
    budget: { totalNotional: 100_000, perTradeCap: 10_000, dailyCap: 50_000, weeklyCap: 100_000, maxOpenPositions: 2 },
  });

  for (let i = 0; i < 19; i += 1) {
    service.recordPrice('BTC', 1_000);
    advance(1_000);
  }
  service.recordPrice('BTC', 2_000);
  advance(1_000);

  const scheduler = startScheduler(service, {
    intervalMs: 1_000_000,
    planner: createMomentumPlanner({ lookback: 20, thresholdBps: 100 }),
  });
  t.after(() => scheduler.stop());

  const result = await scheduler.tick();
  assert.equal(result.planned, 1);
  assert.equal(result.errors, 0);
  const position = service.listPositions(mandate.id)[0];
  assert.equal(position.symbol, 'BTC');
  assert.equal(position.qty, 5);
});

test('schema migration adds mark_price to an existing database', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'eclipse-migrate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'old.db');
  const raw = new DatabaseSync(path);
  raw.exec(`CREATE TABLE positions (
    id TEXT PRIMARY KEY,
    mandate_id TEXT NOT NULL,
    symbol TEXT NOT NULL,
    qty INTEGER NOT NULL,
    notional INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (mandate_id, symbol)
  )`);
  raw.close();

  const db = openDatabase(path);
  const columns = db.prepare('PRAGMA table_info(positions)').all().map((row) => row.name);
  assert.ok(columns.includes('mark_price'));
  const version = db.prepare("SELECT value FROM schema_meta WHERE key = 'version'").get().value;
  assert.equal(version, '4');
  db.close();
});

test('spread, liquidity and slippage checks block bad quotes', (t) => {
  const { service } = setup(t);
  const mandate = active(service);

  service.recordQuote('BTC', { bid: 1_000, ask: 2_000, bidSize: 100_000, askSize: 100_000 });
  const wide = service.previewProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  assert.ok(wide.violations.some((violation) => violation.code === 'spread_too_wide'));

  service.recordQuote('BTC', { bid: 999, ask: 1_000, bidSize: 100_000, askSize: 4_000 });
  const thin = service.previewProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  assert.ok(thin.violations.some((violation) => violation.code === 'insufficient_liquidity'));

  service.recordQuote('BTC', { bid: 999, ask: 1_005, bidSize: 100_000, askSize: 100_000 });
  const slipped = service.previewProposal({
    mandateId: mandate.id,
    orders: [order(10_000, { price: 1_200 })],
  });
  assert.ok(slipped.violations.some((violation) => violation.code === 'price_out_of_band'));

  service.recordQuote('BTC', { bid: 999, ask: 1_000, bidSize: 100_000, askSize: 100_000 });
  const ok = service.previewProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  assert.equal(ok.ok, true);
});

test('requireQuotes rejects symbols without a quote', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = createService({ db, requireQuotes: true });
  const mandate = service.createMandate({
    name: 'Quoted',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 50_000 },
  });
  service.activateMandate(mandate.id);
  const preview = service.previewProposal({
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 1_000, price: 1_000 }],
  });
  assert.ok(preview.violations.some((violation) => violation.code === 'quote_unavailable'));
});

test('stale executing proposals reconcile to failed or executed', async (t) => {
  const { service, db } = setup(t);
  const mandate = active(service);
  const old = new Date(START - 600_000).toISOString();

  const failed = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  await service.approveProposal(failed.id);
  db.prepare(`UPDATE proposals SET status = 'executing', created_at = ? WHERE id = ?`).run(old, failed.id);
  const first = await service.reconcileStale({ olderThanMs: 60_000 });
  assert.equal(first.reconciled, 1);
  assert.equal(service.getProposal(failed.id).status, 'failed');
  assert.ok(
    service
      .getLedger(mandate.id)
      .some((entry) => entry.kind === 'release' && entry.proposalId === failed.id),
  );

  const done = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  await service.approveProposal(done.id);
  db.prepare(
    `INSERT INTO executions
      (id, proposal_id, mandate_id, order_ref, symbol, side, notional, fees, price, qty, status, ts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('exec-reconcile', done.id, mandate.id, 'ref', 'BTC', 'buy', 5_000, 5, 1_000, 5, 'filled', old);
  db.prepare(`UPDATE proposals SET status = 'executing', created_at = ? WHERE id = ?`).run(old, done.id);
  const second = await service.reconcileStale({ olderThanMs: 60_000 });
  assert.equal(second.reconciled, 1);
  assert.equal(service.getProposal(done.id).status, 'executed');
});

test('stale quotes are rejected', (t) => {
  const { service, advance } = setup(t);
  const mandate = active(service);
  service.recordQuote('BTC', { bid: 999, ask: 1_000, bidSize: 100_000, askSize: 100_000 });
  advance(61_000);
  const preview = service.previewProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  assert.equal(preview.ok, false);
  assert.ok(preview.violations.some((violation) => violation.code === 'stale_quote'));
});

test('prune removes old prices and idempotency keys', async (t) => {
  const { service, advance } = setup(t);
  service.recordPrice('BTC', 1_000);
  await service.idempotent('old-key', async () => ({ ok: true }));
  advance(2_000);
  const removed = service.prune({ pricesOlderThanMs: 1_000, idempotencyOlderThanMs: 1_000 });
  assert.equal(removed.prices, 1);
  assert.equal(removed.idempotency, 1);
  assert.equal(service.getPrice('BTC'), null);
});

test('stats reports counters by status', async (t) => {
  const { service } = setup(t);
  const mandate = active(service);
  const fresh = await service.createProposal({ mandateId: mandate.id, orders: [order(5_000)] });
  await service.approveProposal(fresh.id, { execute: true });
  const stats = service.stats();
  assert.equal(stats.mandates.active, 1);
  assert.equal(stats.proposals.executed, 1);
  assert.equal(stats.executions, 1);
  assert.equal(stats.executing, 0);
});

test('backup produces a consistent copy', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'eclipse-backup-'));
  const source = join(dir, 'source.db');
  const target = join(dir, 'copy.db');

  const db = openDatabase(source);
  const service = createService({ db });
  service.createMandate({
    name: 'Backup',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 10_000 },
  });
  db.close();

  const result = spawnSync(process.execPath, ['src/backup.js', target], {
    cwd: process.cwd(),
    env: { ...process.env, ECLIPSE_DB: source },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);

  const copy = openDatabase(target);
  t.after(() => {
    copy.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM mandates').get().n, 1);
  assert.ok(copy.prepare("SELECT value FROM schema_meta WHERE key = 'version'").get().value);
});

test('state survives a process restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'eclipse-restart-'));
  const path = join(dir, 'eclipse.db');

  const db = openDatabase(path);
  const service = createService({ db });
  const mandate = service.createMandate({
    name: 'Restart',
    riskProfileId: 'balanced',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 50_000 },
  });
  service.activateMandate(mandate.id);
  const proposal = await service.createProposal({ mandateId: mandate.id, orders: [order(10_000)] });
  await service.approveProposal(proposal.id, { execute: true });
  db.close();

  const reopened = openDatabase(path);
  t.after(() => {
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const restored = createService({ db: reopened });
  const snapshot = restored.getSnapshot(mandate.id);
  assert.equal(snapshot.mandate.status, 'active');
  assert.equal(snapshot.positions[0].qty, 10);
  assert.equal(snapshot.metrics.committedTotal, 10_010);
});
