import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('mcp server exposes mandate and proposal tools', async (t) => {
  const child = spawn(process.execPath, ['src/mcp.js'], {
    cwd: root,
    env: { ...process.env, ECLIPSE_DB: ':memory:' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let nextId = 1;
  const pending = new Map();

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim()) {
        const message = JSON.parse(line);
        const waiter = pending.get(message.id);
        if (waiter) {
          pending.delete(message.id);
          if (message.error) {
            waiter.reject(Object.assign(new Error(message.error.message), { rpc: message.error }));
          } else {
            waiter.resolve(message.result);
          }
        }
      }
      index = buffer.indexOf('\n');
    }
  });

  t.after(
    () =>
      new Promise((resolve) => {
        child.once('exit', resolve);
        child.stdin.end();
        child.kill();
      }),
  );

  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const tool = async (name, args) => {
    const result = await rpc('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent;
  };

  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  assert.equal(init.serverInfo.name, 'eclipse-mandates');

  const listed = await rpc('tools/list');
  const names = listed.tools.map((tool) => tool.name);
  for (const name of [
    'mandate_create',
    'mandate_pause',
    'proposal_create',
    'proposal_approve',
    'autopilot_run',
    'kill_switch',
    'market_record_price',
    'market_record_quote',
    'reconcile_executions',
    'venue_list',
    'system_stats',
    'mandate_ledger',
  ]) {
    assert.ok(names.includes(name), `missing tool ${name}`);
  }

  const mandate = await tool('mandate_create', {
    name: 'MCP mandate',
    automationLevel: 'autonomous',
    confirmAutonomy: true,
    riskProfileId: 'conservative',
    assetAllowlist: ['BTC'],
    budget: { totalNotional: 50_000, perTradeCap: 10_000, dailyCap: 30_000, weeklyCap: 50_000, maxOpenPositions: 2 },
  });
  assert.equal(mandate.status, 'draft');

  const active = await tool('mandate_activate', { id: mandate.id });
  assert.equal(active.status, 'active');

  const run = await tool('autopilot_run', {
    mandateId: mandate.id,
    orders: [{ symbol: 'BTC', side: 'buy', notional: 5_000, price: 1_000 }],
    rationale: 'mcp smoke test',
  });
  assert.equal(run.autoExecuted, true);
  assert.equal(run.proposal.status, 'executed');

  const snapshot = await tool('mandate_snapshot', { id: mandate.id });
  assert.equal(snapshot.metrics.committedTotal, 5_005);
  assert.equal(snapshot.positions[0].qty, 5);

  const account = await tool('mandate_account_update', { id: mandate.id, equity: 50_000, cash: 50_000 });
  assert.equal(account.drawdownBps, 0);
  assert.equal(account.account.equity, 50_000);

  const paused = await tool('mandate_pause', { id: mandate.id, reason: 'test' });
  assert.equal(paused.status, 'paused');
});
