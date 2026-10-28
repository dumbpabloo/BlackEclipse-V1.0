import { createHash } from 'node:crypto';
import { AppError, notFound } from './errors.js';
import { withTx, newId } from './db.js';
import { minor, positiveMinor, positiveInt } from './money.js';
import { evaluate, normalizeOrders, estimateCost } from './risk.js';
import { AUTOMATION_LEVELS, PRESETS } from './presets.js';
import { createPaperExecutor, createExecutorRegistry } from './executor.js';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const OPEN_STATUSES = new Set(['pending', 'approved']);
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function mapProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    maxPositionPct: row.max_position_pct,
    maxDrawdownBps: row.max_drawdown_bps,
    perTradeCap: row.per_trade_cap,
    dailyCap: row.daily_cap,
    weeklyCap: row.weekly_cap,
    maxLeverageBps: row.max_leverage_bps,
    minCashBuffer: row.min_cash_buffer,
    stopLossBps: row.stop_loss_bps,
    maxSpreadBps: row.max_spread_bps,
    maxSlippageBps: row.max_slippage_bps,
    createdAt: row.created_at,
  };
}

function mapMandate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    automationLevel: row.automation_level,
    riskProfileId: row.risk_profile_id,
    venue: row.venue,
    assetAllowlist: JSON.parse(row.asset_allowlist),
    budget: {
      totalNotional: row.budget_total_notional,
      perTradeCap: row.budget_per_trade_cap,
      dailyCap: row.budget_daily_cap,
      weeklyCap: row.budget_weekly_cap,
      maxOpenPositions: row.budget_max_open_positions,
    },
    flattenOnPause: Boolean(row.flatten_on_pause),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProposal(row) {
  if (!row) return null;
  return {
    id: row.id,
    mandateId: row.mandate_id,
    mandateVersion: row.mandate_version,
    snapshotHash: row.snapshot_hash,
    status: row.status,
    automationLevel: row.automation_level,
    orders: JSON.parse(row.orders_json),
    rationale: row.rationale,
    reservedNotional: row.reserved_notional,
    estCost: row.est_cost,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

function mapExecution(row) {
  return {
    id: row.id,
    proposalId: row.proposal_id,
    mandateId: row.mandate_id,
    orderRef: row.order_ref,
    clientOrderId: row.client_order_id ?? '',
    symbol: row.symbol,
    side: row.side,
    notional: row.notional,
    fees: row.fees,
    price: row.price,
    qty: row.qty,
    status: row.status,
    ts: row.ts,
  };
}

function mapPosition(row) {
  return {
    id: row.id,
    mandateId: row.mandate_id,
    symbol: row.symbol,
    qty: row.qty,
    notional: row.notional,
    markPrice: row.mark_price ?? 0,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row) {
  return {
    id: row.id,
    mandateId: row.mandate_id,
    type: row.type,
    payload: JSON.parse(row.payload),
    ts: row.ts,
  };
}

function mapAccount(row) {
  if (!row) return null;
  return {
    mandateId: row.mandate_id,
    equity: row.equity,
    cash: row.cash,
    peakEquity: row.peak_equity,
    drawdownBps: row.drawdown_bps,
    updatedAt: row.updated_at,
  };
}

function assertString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError('invalid_value', `${field} must be a non-empty string`, 400, { field });
  }
  return value.trim();
}

function assertAutomation(value) {
  if (!AUTOMATION_LEVELS.includes(value)) {
    throw new AppError('invalid_value', `automationLevel must be one of ${AUTOMATION_LEVELS.join(', ')}`, 400, {
      field: 'automationLevel',
      value,
    });
  }
  return value;
}

function normalizeAllowlist(list) {
  if (!Array.isArray(list)) {
    throw new AppError('invalid_value', 'assetAllowlist must be an array', 400, { field: 'assetAllowlist' });
  }
  const out = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new AppError('invalid_value', 'assetAllowlist entries must be non-empty strings', 400);
    }
    out.add(item.trim().toUpperCase());
  }
  return [...out];
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createService({
  db,
  executor = null,
  executors = null,
  clock = () => new Date(),
  ttlMs = DEFAULT_TTL_MS,
  feeBps = 10,
  onEvent = null,
  globalExposureCap = 0,
  requireQuotes = false,
  maxQuoteAgeMs = 60_000,
} = {}) {
  if (!db) throw new Error('db is required');
  const registry = executors ?? createExecutorRegistry();
  const executorFor = (venue) => executor ?? registry.get(venue);
  const nowIso = () => clock().toISOString();
  const tsMillis = () => clock().getTime();

  const stmt = {
    profileById: db.prepare('SELECT * FROM risk_profiles WHERE id = ?'),
    profiles: db.prepare('SELECT * FROM risk_profiles ORDER BY id'),
    insertProfile: db.prepare(`
      INSERT INTO risk_profiles
        (id, name, preset, max_position_pct, max_drawdown_bps, per_trade_cap,
         daily_cap, weekly_cap, max_leverage_bps, min_cash_buffer, stop_loss_bps,
         max_spread_bps, max_slippage_bps, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    mandateById: db.prepare('SELECT * FROM mandates WHERE id = ?'),
    insertMandate: db.prepare(`
      INSERT INTO mandates
        (id, name, status, automation_level, risk_profile_id, venue, asset_allowlist,
         budget_total_notional, budget_per_trade_cap, budget_daily_cap, budget_weekly_cap,
         budget_max_open_positions, flatten_on_pause, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    proposalById: db.prepare('SELECT * FROM proposals WHERE id = ?'),
    insertProposal: db.prepare(`
      INSERT INTO proposals
        (id, mandate_id, mandate_version, snapshot_hash, status, automation_level,
         orders_json, rationale, reserved_notional, est_cost, expires_at, created_at, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertExecution: db.prepare(`
      INSERT OR IGNORE INTO executions
        (id, proposal_id, mandate_id, order_ref, client_order_id, symbol, side, notional, fees, price, qty, status, ts)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertEvent: db.prepare('INSERT INTO mandate_events (mandate_id, type, payload, ts) VALUES (?, ?, ?, ?)'),
    positionBySymbol: db.prepare('SELECT * FROM positions WHERE mandate_id = ? AND symbol = ?'),
    positionsBySymbol: db.prepare('SELECT * FROM positions WHERE symbol = ? AND qty > 0'),
    insertLedger: db.prepare(
      'INSERT INTO budget_ledger (mandate_id, proposal_id, kind, amount, ts) VALUES (?, ?, ?, ?, ?)',
    ),
    insertPrice: db.prepare('INSERT OR REPLACE INTO market_prices (symbol, ts, price) VALUES (?, ?, ?)'),
    priceHistory: db.prepare('SELECT ts, price FROM market_prices WHERE symbol = ? ORDER BY ts DESC LIMIT ?'),
    latestPrice: db.prepare('SELECT ts, price FROM market_prices WHERE symbol = ? ORDER BY ts DESC LIMIT 1'),
    quoteBySymbol: db.prepare('SELECT * FROM market_quotes WHERE symbol = ?'),
    upsertQuote: db.prepare(`
      INSERT INTO market_quotes (symbol, bid, ask, bid_size, ask_size, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (symbol) DO UPDATE SET
        bid = excluded.bid,
        ask = excluded.ask,
        bid_size = excluded.bid_size,
        ask_size = excluded.ask_size,
        updated_at = excluded.updated_at
    `),
    idempotencyGet: db.prepare('SELECT response FROM idempotency_keys WHERE key = ?'),
    idempotencyPut: db.prepare(
      'INSERT OR IGNORE INTO idempotency_keys (key, response, created_at) VALUES (?, ?, ?)',
    ),
    accountByMandate: db.prepare('SELECT * FROM mandate_accounts WHERE mandate_id = ?'),
    upsertAccount: db.prepare(`
      INSERT INTO mandate_accounts (mandate_id, equity, cash, peak_equity, drawdown_bps, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (mandate_id) DO UPDATE SET
        equity = excluded.equity,
        cash = excluded.cash,
        peak_equity = excluded.peak_equity,
        drawdown_bps = excluded.drawdown_bps,
        updated_at = excluded.updated_at
    `),
  };

  function requireProfile(id) {
    const row = stmt.profileById.get(id);
    if (!row) throw notFound('risk profile', id);
    return mapProfile(row);
  }

  function requireMandate(id) {
    const row = stmt.mandateById.get(id);
    if (!row) throw notFound('mandate', id);
    return mapMandate(row);
  }

  function requireProposal(id) {
    const row = stmt.proposalById.get(id);
    if (!row) throw notFound('proposal', id);
    return mapProposal(row);
  }

  function event(mandateId, type, payload = {}, ts = nowIso()) {
    stmt.insertEvent.run(mandateId, type, JSON.stringify(payload), ts);
    if (onEvent) {
      try {
        onEvent({ mandateId, type, payload, ts });
      } catch {}
    }
  }

  function ledger(mandateId, proposalId, kind, amount, ts = nowIso()) {
    stmt.insertLedger.run(mandateId, proposalId, kind, amount, ts);
  }

  function collectMetrics(mandateId, { excludeProposalId = '', at = nowIso(), drawdownBps = 0 } = {}) {
    const reserved = db
      .prepare(
        `SELECT COALESCE(SUM(reserved_notional), 0) AS v FROM proposals
         WHERE mandate_id = ? AND status IN ('pending','approved','executing') AND id <> ?`,
      )
      .get(mandateId, excludeProposalId).v;
    const committed = db
      .prepare(
        `SELECT COALESCE(SUM(notional + fees), 0) AS v FROM executions
         WHERE mandate_id = ? AND side = 'buy' AND status IN ('filled','partial')`,
      )
      .get(mandateId).v;
    const spentToday = db
      .prepare(
        `SELECT COALESCE(SUM(notional + fees), 0) AS v FROM executions
         WHERE mandate_id = ? AND side = 'buy' AND status IN ('filled','partial') AND ts >= ?`,
      )
      .get(mandateId, new Date(Date.parse(at) - DAY_MS).toISOString()).v;
    const spentWeek = db
      .prepare(
        `SELECT COALESCE(SUM(notional + fees), 0) AS v FROM executions
         WHERE mandate_id = ? AND side = 'buy' AND status IN ('filled','partial') AND ts >= ?`,
      )
      .get(mandateId, new Date(Date.parse(at) - WEEK_MS).toISOString()).v;
    const positions = db.prepare('SELECT * FROM positions WHERE mandate_id = ?').all(mandateId).map(mapPosition);
    const positionsNotional = positions.filter((p) => p.qty > 0).reduce((sum, p) => sum + p.notional, 0);
    const globalPositions = db
      .prepare('SELECT COALESCE(SUM(notional), 0) AS v FROM positions WHERE qty > 0')
      .get().v;
    const globalReserved = db
      .prepare(
        `SELECT COALESCE(SUM(reserved_notional), 0) AS v FROM proposals
         WHERE status IN ('pending','approved','executing') AND id <> ?`,
      )
      .get(excludeProposalId).v;
    return {
      reservedNotional: reserved,
      committedTotal: committed,
      spentToday,
      spentWeek,
      openPositions: positions,
      positionsNotional,
      drawdownBps,
      globalExposure: globalPositions + globalReserved,
      globalExposureCap,
    };
  }

  function getAccount(mandateId) {
    return mapAccount(stmt.accountByMandate.get(mandateId));
  }

  function resolveAccount(mandateId, override) {
    const stored = getAccount(mandateId);
    if (!override) return stored;
    return {
      equity: override.equity ?? stored?.equity ?? 0,
      cash: override.cash ?? stored?.cash ?? 0,
      drawdownBps: override.drawdownBps ?? stored?.drawdownBps ?? 0,
    };
  }

  function updateAccount(mandateId, { equity, cash } = {}) {
    const mandate = requireMandate(mandateId);
    if (mandate.status === 'revoked') {
      throw new AppError('invalid_state', 'cannot update the account of a revoked mandate', 409);
    }
    const nextEquity = minor(equity, 'equity');
    const nextCash = minor(cash ?? equity, 'cash');
    const previous = getAccount(mandateId);
    const peakEquity = Math.max(previous?.peakEquity ?? 0, nextEquity);
    const drawdownBps = peakEquity > 0 ? Math.floor(((peakEquity - nextEquity) * 10_000) / peakEquity) : 0;
    const ts = nowIso();
    stmt.upsertAccount.run(mandateId, nextEquity, nextCash, peakEquity, drawdownBps, ts);
    event(mandateId, 'account_updated', { equity: nextEquity, cash: nextCash, drawdownBps }, ts);

    const profile = requireProfile(mandate.riskProfileId);
    let halted = false;
    if (mandate.status === 'active' && drawdownBps > profile.maxDrawdownBps) {
      haltMandate(mandateId, {
        reason: `drawdown ${drawdownBps}bps exceeded ${profile.maxDrawdownBps}bps`,
      });
      halted = true;
    }
    return {
      account: getAccount(mandateId),
      drawdownBps,
      halted,
      mandate: requireMandate(mandateId),
    };
  }

  function getQuote(symbol) {
    const sym = assertString(symbol, 'symbol').toUpperCase();
    const row = stmt.quoteBySymbol.get(sym);
    if (!row) return null;
    return {
      symbol: row.symbol,
      bid: row.bid,
      ask: row.ask,
      bidSize: row.bid_size,
      askSize: row.ask_size,
      updatedAt: row.updated_at,
    };
  }

  function quotesFor(orders) {
    const map = {};
    for (const order of orders) {
      const symbol = order.symbol.toUpperCase();
      if (!(symbol in map)) map[symbol] = getQuote(symbol);
    }
    return map;
  }

  function recordQuote(symbol, { bid, ask, bidSize, askSize, ts = nowIso() } = {}) {
    const sym = assertString(symbol, 'symbol').toUpperCase();
    const bidPrice = positiveMinor(bid, 'bid');
    const askPrice = positiveMinor(ask, 'ask');
    if (askPrice < bidPrice) {
      throw new AppError('invalid_quote', 'ask must be greater than or equal to bid', 400);
    }
    const bidQty = minor(bidSize ?? 0, 'bidSize');
    const askQty = minor(askSize ?? 0, 'askSize');
    stmt.upsertQuote.run(sym, bidPrice, askPrice, bidQty, askQty, ts);
    return getQuote(sym);
  }

  function recordPrice(symbol, price, ts = nowIso()) {
    const sym = assertString(symbol, 'symbol').toUpperCase();
    const value = positiveMinor(price, 'price');
    stmt.insertPrice.run(sym, ts, value);
    const affected = stmt.positionsBySymbol.all(sym);
    const update = db.prepare('UPDATE positions SET mark_price = ?, updated_at = ? WHERE id = ?');
    for (const row of affected) update.run(value, ts, row.id);

    const halted = [];
    for (const mandateId of new Set(affected.map((row) => row.mandate_id))) {
      const mandate = requireMandate(mandateId);
      if (mandate.status !== 'active') continue;
      const profile = requireProfile(mandate.riskProfileId);
      for (const position of listPositions(mandateId)) {
        if (position.qty <= 0 || position.notional <= 0 || position.markPrice <= 0) continue;
        const valueNow = position.qty * position.markPrice;
        const pnlBps = Math.floor(((valueNow - position.notional) * 10_000) / position.notional);
        if (pnlBps <= -profile.stopLossBps) {
          haltMandate(mandateId, { reason: `stop-loss on ${position.symbol}: ${pnlBps}bps` });
          event(mandateId, 'stop_loss_triggered', {
            symbol: position.symbol,
            pnlBps,
            markPrice: position.markPrice,
          });
          halted.push({ mandateId, symbol: position.symbol, pnlBps });
          break;
        }
      }
    }
    return { symbol: sym, price: value, updatedPositions: affected.length, halted };
  }

  function getPrice(symbol) {
    const row = stmt.latestPrice.get(assertString(symbol, 'symbol').toUpperCase());
    return row ? { symbol: symbol.toUpperCase(), ts: row.ts, price: row.price } : null;
  }

  function getPriceHistory(symbol, limit = 50) {
    const rows = stmt.priceHistory.all(
      assertString(symbol, 'symbol').toUpperCase(),
      Math.max(1, Math.min(Number(limit) || 50, 500)),
    );
    return rows.reverse().map((row) => ({ ts: row.ts, price: row.price }));
  }

  function haltAll({ reason = 'global kill switch' } = {}) {
    const affected = listMandates().filter(
      (mandate) => mandate.status === 'active' || mandate.status === 'paused',
    );
    const halted = [];
    for (const mandate of affected) {
      halted.push(haltMandate(mandate.id, { reason }));
    }
    return { halted: halted.map((mandate) => mandate.id), count: halted.length };
  }

  const inflightIdempotency = new Map();

  async function idempotent(key, fn) {
    if (!key) return fn();
    const cached = stmt.idempotencyGet.get(key);
    if (cached) return JSON.parse(cached.response);
    if (inflightIdempotency.has(key)) return inflightIdempotency.get(key);
    const promise = (async () => {
      const result = await fn();
      stmt.idempotencyPut.run(key, JSON.stringify(result ?? null), nowIso());
      return result;
    })();
    inflightIdempotency.set(key, promise);
    try {
      return await promise;
    } finally {
      inflightIdempotency.delete(key);
    }
  }

  function countExecuting() {
    return db.prepare(`SELECT COUNT(*) AS n FROM proposals WHERE status = 'executing'`).get().n;
  }

  function stats() {
    const byStatus = (table) =>
      Object.fromEntries(
        db
          .prepare(`SELECT status, COUNT(*) AS n FROM ${table} GROUP BY status`)
          .all()
          .map((row) => [row.status, row.n]),
      );
    return {
      mandates: byStatus('mandates'),
      proposals: byStatus('proposals'),
      executions: db.prepare('SELECT COUNT(*) AS n FROM executions').get().n,
      executing: countExecuting(),
      ledgerEntries: db.prepare('SELECT COUNT(*) AS n FROM budget_ledger').get().n,
      prices: db.prepare('SELECT COUNT(*) AS n FROM market_prices').get().n,
    };
  }

  function prune({ pricesOlderThanMs = 7 * DAY_MS, idempotencyOlderThanMs = 7 * DAY_MS, eventsOlderThanMs = 0 } = {}) {
    const removed = { prices: 0, idempotency: 0, events: 0 };
    if (pricesOlderThanMs > 0) {
      removed.prices = Number(
        db
          .prepare('DELETE FROM market_prices WHERE ts < ?')
          .run(new Date(tsMillis() - pricesOlderThanMs).toISOString()).changes,
      );
    }
    if (idempotencyOlderThanMs > 0) {
      removed.idempotency = Number(
        db
          .prepare('DELETE FROM idempotency_keys WHERE created_at < ?')
          .run(new Date(tsMillis() - idempotencyOlderThanMs).toISOString()).changes,
      );
    }
    if (eventsOlderThanMs > 0) {
      removed.events = Number(
        db
          .prepare('DELETE FROM mandate_events WHERE ts < ?')
          .run(new Date(tsMillis() - eventsOlderThanMs).toISOString()).changes,
      );
    }
    return removed;
  }

  function getLedger(mandateId, limit = 100) {
    return db
      .prepare('SELECT * FROM budget_ledger WHERE mandate_id = ? ORDER BY id DESC LIMIT ?')
      .all(mandateId, Math.max(1, Math.min(Number(limit) || 100, 500)))
      .map((row) => ({
        id: row.id,
        mandateId: row.mandate_id,
        proposalId: row.proposal_id,
        kind: row.kind,
        amount: row.amount,
        ts: row.ts,
      }));
  }

  function createRiskProfile({ name, preset = 'balanced', overrides = {} } = {}) {
    const base = PRESETS[preset];
    if (!base) {
      throw new AppError('invalid_value', `unknown preset ${preset}`, 400, { preset });
    }
    const fields = { ...base, ...overrides };
    for (const key of Object.keys(base)) {
      minor(fields[key], `risk profile ${key}`);
    }
    const id = newId();
    const ts = nowIso();
    stmt.insertProfile.run(
      id,
      name ? assertString(name, 'name') : `${preset} custom`,
      preset,
      fields.maxPositionPct,
      fields.maxDrawdownBps,
      fields.perTradeCap,
      fields.dailyCap,
      fields.weeklyCap,
      fields.maxLeverageBps,
      fields.minCashBuffer,
      fields.stopLossBps,
      fields.maxSpreadBps,
      fields.maxSlippageBps,
      ts,
    );
    return requireProfile(id);
  }

  function createMandate(input = {}) {
    const name = assertString(input.name, 'name');
    const riskProfileId = input.riskProfileId ?? 'balanced';
    const profile = requireProfile(riskProfileId);
    const automationLevel = assertAutomation(input.automationLevel ?? 'propose_only');
    if (automationLevel === 'autonomous' && input.confirmAutonomy !== true) {
      throw new AppError(
        'autonomy_not_confirmed',
        'autonomous mandates require explicit confirmAutonomy: true',
        400,
      );
    }
    const budget = input.budget ?? {};
    const totalNotional = positiveMinor(budget.totalNotional, 'budget.totalNotional');
    const perTradeCap =
      budget.perTradeCap === undefined ? profile.perTradeCap : positiveMinor(budget.perTradeCap, 'budget.perTradeCap');
    const dailyCap =
      budget.dailyCap === undefined ? profile.dailyCap : positiveMinor(budget.dailyCap, 'budget.dailyCap');
    const weeklyCap =
      budget.weeklyCap === undefined ? profile.weeklyCap : positiveMinor(budget.weeklyCap, 'budget.weeklyCap');
    const maxOpenPositions =
      budget.maxOpenPositions === undefined
        ? 5
        : positiveInt(budget.maxOpenPositions, 'budget.maxOpenPositions');
    const assetAllowlist = normalizeAllowlist(input.assetAllowlist ?? []);
    const venue = input.venue ? assertString(input.venue, 'venue') : 'paper';
    const flattenOnPause = input.flattenOnPause === true ? 1 : 0;
    const id = newId();
    const ts = nowIso();
    stmt.insertMandate.run(
      id,
      name,
      'draft',
      automationLevel,
      riskProfileId,
      venue,
      JSON.stringify(assetAllowlist),
      totalNotional,
      perTradeCap,
      dailyCap,
      weeklyCap,
      maxOpenPositions,
      flattenOnPause,
      1,
      ts,
      ts,
    );
    event(id, 'mandate_created', { automationLevel, riskProfileId }, ts);
    return requireMandate(id);
  }

  function updateMandate(id, patch = {}) {
    const current = requireMandate(id);
    if (current.status === 'revoked') {
      throw new AppError('invalid_state', 'revoked mandates cannot be updated', 409);
    }
    const next = {
      name: patch.name === undefined ? current.name : assertString(patch.name, 'name'),
      automationLevel:
        patch.automationLevel === undefined ? current.automationLevel : assertAutomation(patch.automationLevel),
      riskProfileId: patch.riskProfileId ?? current.riskProfileId,
      venue: patch.venue === undefined ? current.venue : assertString(patch.venue, 'venue'),
      assetAllowlist:
        patch.assetAllowlist === undefined ? current.assetAllowlist : normalizeAllowlist(patch.assetAllowlist),
      flattenOnPause: patch.flattenOnPause === undefined ? current.flattenOnPause : patch.flattenOnPause === true,
      budget: { ...current.budget },
    };
    if (next.automationLevel === 'autonomous' && current.automationLevel !== 'autonomous' && patch.confirmAutonomy !== true) {
      throw new AppError(
        'autonomy_not_confirmed',
        'enabling autonomous mode requires explicit confirmAutonomy: true',
        400,
      );
    }
    requireProfile(next.riskProfileId);
    if (patch.budget) {
      const b = patch.budget;
      if (b.totalNotional !== undefined) next.budget.totalNotional = positiveMinor(b.totalNotional, 'budget.totalNotional');
      if (b.perTradeCap !== undefined) next.budget.perTradeCap = positiveMinor(b.perTradeCap, 'budget.perTradeCap');
      if (b.dailyCap !== undefined) next.budget.dailyCap = positiveMinor(b.dailyCap, 'budget.dailyCap');
      if (b.weeklyCap !== undefined) next.budget.weeklyCap = positiveMinor(b.weeklyCap, 'budget.weeklyCap');
      if (b.maxOpenPositions !== undefined)
        next.budget.maxOpenPositions = positiveInt(b.maxOpenPositions, 'budget.maxOpenPositions');
    }
    const ts = nowIso();
    const version = current.version + 1;
    withTx(db, () => {
      db.prepare(
        `UPDATE mandates SET name = ?, automation_level = ?, risk_profile_id = ?, venue = ?,
         asset_allowlist = ?, budget_total_notional = ?, budget_per_trade_cap = ?, budget_daily_cap = ?,
         budget_weekly_cap = ?, budget_max_open_positions = ?, flatten_on_pause = ?, version = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        next.name,
        next.automationLevel,
        next.riskProfileId,
        next.venue,
        JSON.stringify(next.assetAllowlist),
        next.budget.totalNotional,
        next.budget.perTradeCap,
        next.budget.dailyCap,
        next.budget.weeklyCap,
        next.budget.maxOpenPositions,
        next.flattenOnPause ? 1 : 0,
        version,
        ts,
        id,
      );
      cancelOpenProposals(id, 'mandate_updated', ts);
    });
    event(id, 'mandate_updated', { version, fields: Object.keys(patch) }, ts);
    return requireMandate(id);
  }

  function cancelOpenProposals(mandateId, reason, ts = nowIso()) {
    const rows = db
      .prepare(
        `SELECT id, reserved_notional FROM proposals WHERE mandate_id = ? AND status IN ('pending','approved')`,
      )
      .all(mandateId);
    const update = db.prepare(`UPDATE proposals SET status = 'cancelled', decided_at = ? WHERE id = ?`);
    for (const row of rows) {
      update.run(ts, row.id);
      ledger(mandateId, row.id, 'release', row.reserved_notional, ts);
      event(mandateId, 'proposal_cancelled', { proposalId: row.id, reason }, ts);
    }
    return rows.length;
  }

  function activateMandate(id) {
    const mandate = requireMandate(id);
    if (mandate.status !== 'draft') {
      throw new AppError('invalid_state', `cannot activate a ${mandate.status} mandate`, 409);
    }
    if (mandate.assetAllowlist.length === 0) {
      throw new AppError('invalid_state', 'mandate requires at least one asset in the allowlist', 409);
    }
    const ts = nowIso();
    db.prepare(`UPDATE mandates SET status = 'active', updated_at = ? WHERE id = ?`).run(ts, id);
    event(id, 'mandate_activated', {}, ts);
    return requireMandate(id);
  }

  async function liquidateMandate(mandate, reason, ts = nowIso()) {
    const positions = db
      .prepare('SELECT * FROM positions WHERE mandate_id = ? AND qty > 0')
      .all(mandate.id)
      .map(mapPosition);
    if (!positions.length) return { proposalId: null, executions: 0 };
    const orders = positions.map((position) => {
      const price =
        position.markPrice > 0 ? position.markPrice : Math.max(1, Math.round(position.notional / position.qty));
      return { symbol: position.symbol, side: 'sell', notional: position.qty * price, price };
    });
    const id = newId();
    const snapshotHash = sha256(JSON.stringify({ mandateId: mandate.id, orders, reason, createdAt: ts }));
    stmt.insertProposal.run(
      id,
      mandate.id,
      mandate.version,
      snapshotHash,
      'executing',
      'flatten',
      JSON.stringify(orders),
      `flatten on pause: ${reason}`,
      0,
      0,
      new Date(tsMillis() + ttlMs).toISOString(),
      ts,
      null,
    );
    let count = 0;
    try {
      const adapter = executorFor(mandate.venue);
      for (const order of orders) {
        const clientOrderId = `${id}-${count}`;
        const fill = await adapter.execute(order, { now: ts, mandate, clientOrderId });
        withTx(db, () => {
          const inserted = stmt.insertExecution.run(
            fill.id,
            id,
            mandate.id,
            fill.orderRef,
            clientOrderId,
            fill.symbol,
            fill.side,
            fill.notional,
            fill.fees,
            fill.price,
            fill.qty,
            fill.status,
            fill.ts,
          );
          if (inserted.changes === 1) applyPosition(mandate.id, fill, ts);
        });
        count += 1;
      }
      const finishedAt = nowIso();
      db.prepare(`UPDATE proposals SET status = 'executed', decided_at = ? WHERE id = ?`).run(finishedAt, id);
      event(mandate.id, 'flatten_executed', { proposalId: id, fills: count }, finishedAt);
      return { proposalId: id, executions: count };
    } catch (error) {
      const failedAt = nowIso();
      db.prepare(`UPDATE proposals SET status = 'failed', decided_at = ? WHERE id = ?`).run(failedAt, id);
      event(mandate.id, 'flatten_failed', { proposalId: id, message: error.message }, failedAt);
      throw error;
    }
  }

  async function pauseMandate(id, { flatten = false, reason = '' } = {}) {
    const mandate = requireMandate(id);
    if (mandate.status !== 'active') {
      throw new AppError('invalid_state', `cannot pause a ${mandate.status} mandate`, 409);
    }
    const ts = nowIso();
    let cancelled = 0;
    withTx(db, () => {
      db.prepare(`UPDATE mandates SET status = 'paused', updated_at = ? WHERE id = ?`).run(ts, id);
      cancelled = cancelOpenProposals(id, 'mandate_paused', ts);
    });
    event(id, 'mandate_paused', { reason, flatten, cancelled }, ts);
    let flattened = null;
    if (flatten) {
      event(id, 'flatten_requested', { reason }, ts);
      try {
        flattened = await liquidateMandate(requireMandate(id), reason || 'pause', ts);
      } catch (error) {
        flattened = { error: error.message };
      }
    }
    return { ...requireMandate(id), flatten: flattened };
  }

  function resumeMandate(id, { reason = '' } = {}) {
    const mandate = requireMandate(id);
    if (mandate.status !== 'paused') {
      throw new AppError('invalid_state', `cannot resume a ${mandate.status} mandate`, 409);
    }
    const ts = nowIso();
    db.prepare(`UPDATE mandates SET status = 'active', updated_at = ? WHERE id = ?`).run(ts, id);
    event(id, 'mandate_resumed', { reason }, ts);
    return requireMandate(id);
  }

  function haltMandate(id, { reason = 'risk limit breached' } = {}) {
    const mandate = requireMandate(id);
    if (mandate.status !== 'active' && mandate.status !== 'paused') {
      throw new AppError('invalid_state', `cannot halt a ${mandate.status} mandate`, 409);
    }
    const ts = nowIso();
    withTx(db, () => {
      db.prepare(`UPDATE mandates SET status = 'halted', updated_at = ? WHERE id = ?`).run(ts, id);
      cancelOpenProposals(id, 'mandate_halted', ts);
    });
    event(id, 'mandate_halted', { reason }, ts);
    return requireMandate(id);
  }

  function acknowledgeMandate(id, { note = '' } = {}) {
    const mandate = requireMandate(id);
    if (mandate.status !== 'halted') {
      throw new AppError('invalid_state', `only halted mandates can be acknowledged`, 409);
    }
    const ts = nowIso();
    db.prepare(`UPDATE mandates SET status = 'active', updated_at = ? WHERE id = ?`).run(ts, id);
    event(id, 'mandate_acknowledged', { note }, ts);
    return requireMandate(id);
  }

  function revokeMandate(id, { reason = '' } = {}) {
    const mandate = requireMandate(id);
    if (mandate.status === 'revoked') {
      throw new AppError('invalid_state', 'mandate is already revoked', 409);
    }
    const ts = nowIso();
    withTx(db, () => {
      db.prepare(`UPDATE mandates SET status = 'revoked', updated_at = ? WHERE id = ?`).run(ts, id);
      cancelOpenProposals(id, 'mandate_revoked', ts);
    });
    event(id, 'mandate_revoked', { reason }, ts);
    return requireMandate(id);
  }

  function listMandates({ status } = {}) {
    const rows = status
      ? db.prepare('SELECT * FROM mandates WHERE status = ? ORDER BY created_at DESC').all(status)
      : db.prepare('SELECT * FROM mandates ORDER BY created_at DESC').all();
    return rows.map(mapMandate);
  }

  async function createProposal({ mandateId, orders, rationale = '', ttl, account = null } = {}) {
    const normalized = normalizeOrders(orders);
    const mandate = requireMandate(mandateId);
    if (mandate.status !== 'active') {
      throw new AppError('mandate_not_active', `cannot propose on a ${mandate.status} mandate`, 409);
    }
    const profile = requireProfile(mandate.riskProfileId);
    const ts = nowIso();
    const effectiveAccount = resolveAccount(mandateId, account);
    const metrics = collectMetrics(mandateId, {
      at: ts,
      drawdownBps: effectiveAccount?.drawdownBps ?? 0,
    });
    metrics.quotes = quotesFor(normalized);
    metrics.requireQuotes = requireQuotes;
    metrics.now = ts;
    metrics.maxQuoteAgeMs = maxQuoteAgeMs;
    const check = evaluate({ mandate, profile, orders: normalized, metrics, account: effectiveAccount });
    if (!check.ok) {
      if (effectiveAccount && effectiveAccount.drawdownBps > profile.maxDrawdownBps) {
        haltMandate(mandateId, {
          reason: `drawdown ${effectiveAccount.drawdownBps}bps exceeded ${profile.maxDrawdownBps}bps`,
        });
      }
      throw new AppError('risk_violation', 'Proposal violates mandate limits', 422, { violations: check.violations });
    }
    const id = newId();
    const expiresAt = new Date(tsMillis() + (ttl ?? ttlMs)).toISOString();
    const snapshotHash = sha256(
      JSON.stringify({
        mandateId,
        mandateVersion: mandate.version,
        orders: normalized,
        rationale,
        createdAt: ts,
      }),
    );
    const estCost = estimateCost(normalized, feeBps);
    withTx(db, () => {
      stmt.insertProposal.run(
        id,
        mandateId,
        mandate.version,
        snapshotHash,
        'pending',
        mandate.automationLevel,
        JSON.stringify(normalized),
        String(rationale),
        check.totals.notional,
        estCost,
        expiresAt,
        ts,
        null,
      );
      ledger(mandateId, id, 'reserve', check.totals.notional, ts);
      event(mandateId, 'proposal_created', { proposalId: id, notional: check.totals.notional }, ts);
    });
    if (mandate.automationLevel === 'autonomous') {
      await approveProposal(id, { execute: true, actor: 'autopilot' });
    }
    return requireProposal(id);
  }

  function previewProposal({ mandateId, orders, rationale = '', account = null } = {}) {
    const normalized = normalizeOrders(orders);
    const mandate = requireMandate(mandateId);
    const profile = requireProfile(mandate.riskProfileId);
    const ts = nowIso();
    const effectiveAccount = resolveAccount(mandateId, account);
    const metrics = collectMetrics(mandateId, {
      at: ts,
      drawdownBps: effectiveAccount?.drawdownBps ?? 0,
    });
    metrics.quotes = quotesFor(normalized);
    metrics.requireQuotes = requireQuotes;
    metrics.now = ts;
    metrics.maxQuoteAgeMs = maxQuoteAgeMs;
    const check = evaluate({ mandate, profile, orders: normalized, metrics, account: effectiveAccount });
    return {
      ok: check.ok,
      violations: check.violations,
      totals: { ...check.totals, estCost: estimateCost(normalized, feeBps) },
      availableNotional: Math.max(
        mandate.budget.totalNotional - metrics.committedTotal - metrics.reservedNotional,
        0,
      ),
    };
  }

  function listProposals({ mandateId, status, limit = 50 } = {}) {
    const clauses = [];
    const params = [];
    if (mandateId) {
      clauses.push('mandate_id = ?');
      params.push(mandateId);
    }
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT * FROM proposals ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, Math.max(1, Math.min(Number(limit) || 50, 500)));
    return rows.map(mapProposal);
  }

  async function approveProposal(id, { execute = false, actor = 'human' } = {}) {
    const proposal = requireProposal(id);
    if (!OPEN_STATUSES.has(proposal.status)) {
      throw new AppError('invalid_state', `cannot approve a ${proposal.status} proposal`, 409);
    }
    const ts = nowIso();
    if (Date.parse(proposal.expiresAt) <= tsMillis()) {
      db.prepare(`UPDATE proposals SET status = 'expired', decided_at = ? WHERE id = ?`).run(ts, id);
      ledger(proposal.mandateId, id, 'release', proposal.reservedNotional, ts);
      event(proposal.mandateId, 'proposal_expired', { proposalId: id }, ts);
      throw new AppError('proposal_expired', 'proposal expired before approval', 409);
    }
    withTx(db, () => {
      db.prepare(`UPDATE proposals SET status = 'approved', decided_at = ? WHERE id = ?`).run(ts, id);
      event(proposal.mandateId, 'proposal_approved', { proposalId: id, actor }, ts);
    });
    if (execute || proposal.automationLevel !== 'propose_only') {
      return executeProposal(id);
    }
    return requireProposal(id);
  }

  function rejectProposal(id, { reason = '', actor = 'human' } = {}) {
    const proposal = requireProposal(id);
    if (!OPEN_STATUSES.has(proposal.status)) {
      throw new AppError('invalid_state', `cannot reject a ${proposal.status} proposal`, 409);
    }
    const ts = nowIso();
    db.prepare(`UPDATE proposals SET status = 'rejected', decided_at = ? WHERE id = ?`).run(ts, id);
    ledger(proposal.mandateId, id, 'release', proposal.reservedNotional, ts);
    event(proposal.mandateId, 'proposal_rejected', { proposalId: id, reason, actor }, ts);
    return requireProposal(id);
  }

  function applyPosition(mandateId, fill, ts) {
    const existing = stmt.positionBySymbol.get(mandateId, fill.symbol);
    const delta = fill.side === 'buy' ? fill.qty : -fill.qty;
    if (!existing) {
      if (delta <= 0) return;
      db.prepare(
        `INSERT INTO positions (id, mandate_id, symbol, qty, notional, mark_price, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(newId(), mandateId, fill.symbol, delta, fill.notional, fill.price, ts);
      return;
    }
    const qty = existing.qty + delta;
    if (qty <= 0) {
      db.prepare('DELETE FROM positions WHERE id = ?').run(existing.id);
      return;
    }
    const notional =
      fill.side === 'buy'
        ? existing.notional + fill.notional
        : Math.max(existing.notional - fill.notional, 0);
    db.prepare('UPDATE positions SET qty = ?, notional = ?, mark_price = ?, updated_at = ? WHERE id = ?').run(
      qty,
      notional,
      fill.price,
      ts,
      existing.id,
    );
  }

  async function executeProposal(id) {
    const proposal = requireProposal(id);
    if (proposal.status !== 'approved') {
      throw new AppError('invalid_state', `cannot execute a ${proposal.status} proposal`, 409);
    }
    const mandate = requireMandate(proposal.mandateId);
    if (mandate.status !== 'active') {
      throw new AppError('mandate_not_active', `cannot execute on a ${mandate.status} mandate`, 409);
    }
    if (mandate.version !== proposal.mandateVersion) {
      throw new AppError('stale_proposal', 'proposal was created against an older mandate version', 409);
    }
    const claimed = db
      .prepare(`UPDATE proposals SET status = 'executing' WHERE id = ? AND status = 'approved'`)
      .run(id);
    if (claimed.changes !== 1) {
      throw new AppError('invalid_state', 'proposal is already being executed', 409);
    }
    const profile = requireProfile(mandate.riskProfileId);
    const ts = nowIso();
    const account = getAccount(mandate.id);
    const metrics = collectMetrics(mandate.id, {
      excludeProposalId: proposal.id,
      at: ts,
      drawdownBps: account?.drawdownBps ?? 0,
    });
    metrics.quotes = quotesFor(proposal.orders);
    metrics.requireQuotes = requireQuotes;
    metrics.now = ts;
    metrics.maxQuoteAgeMs = maxQuoteAgeMs;
    const check = evaluate({ mandate, profile, orders: proposal.orders, metrics, account });
    if (!check.ok) {
      const failedAt = nowIso();
      db.prepare(`UPDATE proposals SET status = 'failed', decided_at = ? WHERE id = ?`).run(failedAt, id);
      ledger(mandate.id, id, 'release', proposal.reservedNotional, failedAt);
      event(mandate.id, 'proposal_failed', { proposalId: id, violations: check.violations }, failedAt);
      if (account && account.drawdownBps > profile.maxDrawdownBps) {
        haltMandate(mandate.id, {
          reason: `drawdown ${account.drawdownBps}bps exceeded ${profile.maxDrawdownBps}bps`,
        });
      }
      throw new AppError('risk_violation', 'Proposal no longer satisfies mandate limits', 422, {
        violations: check.violations,
      });
    }
    const fills = [];
    try {
      const adapter = executorFor(mandate.venue);
      for (let index = 0; index < proposal.orders.length; index += 1) {
        const order = proposal.orders[index];
        const clientOrderId = `${id}-${index}`;
        const fill = await adapter.execute(order, { now: ts, mandate, clientOrderId });
        let inserted = false;
        withTx(db, () => {
          const result = stmt.insertExecution.run(
            fill.id,
            id,
            mandate.id,
            fill.orderRef,
            clientOrderId,
            fill.symbol,
            fill.side,
            fill.notional,
            fill.fees,
            fill.price,
            fill.qty,
            fill.status,
            fill.ts,
          );
          inserted = result.changes === 1;
          if (inserted) applyPosition(mandate.id, fill, ts);
        });
        if (inserted) {
          fills.push(
            mapExecution({
              ...fill,
              proposal_id: id,
              mandate_id: mandate.id,
              order_ref: fill.orderRef,
              client_order_id: clientOrderId,
            }),
          );
        }
      }
      const finishedAt = nowIso();
      db.prepare(`UPDATE proposals SET status = 'executed', decided_at = ? WHERE id = ?`).run(finishedAt, id);
      ledger(mandate.id, id, 'commit', proposal.reservedNotional, finishedAt);
      event(
        mandate.id,
        'proposal_executed',
        { proposalId: id, fills: fills.length, notional: check.totals.notional },
        finishedAt,
      );
      return { proposal: requireProposal(id), executions: fills };
    } catch (error) {
      const failedAt = nowIso();
      db.prepare(`UPDATE proposals SET status = 'failed', decided_at = ? WHERE id = ?`).run(failedAt, id);
      ledger(mandate.id, id, 'release', proposal.reservedNotional, failedAt);
      event(mandate.id, 'proposal_failed', { proposalId: id, message: error.message }, failedAt);
      throw error;
    }
  }

  async function reconcileStale({ olderThanMs = 300_000 } = {}) {
    const ts = nowIso();
    const cutoff = new Date(tsMillis() - olderThanMs).toISOString();
    const rows = db
      .prepare(`SELECT * FROM proposals WHERE status = 'executing' AND created_at <= ?`)
      .all(cutoff);
    const results = [];
    let pending = 0;

    for (const row of rows) {
      const proposal = mapProposal(row);
      let mandate = null;
      try {
        mandate = requireMandate(proposal.mandateId);
      } catch {
        mandate = null;
      }
      let adapter = null;
      if (mandate) {
        try {
          adapter = executorFor(mandate.venue);
        } catch {
          adapter = null;
        }
      }

      let fills = db
        .prepare('SELECT COUNT(*) AS n FROM executions WHERE proposal_id = ?')
        .get(proposal.id).n;

      if (fills === 0) {
        if (!adapter || typeof adapter.lookup !== 'function') {
          if (mandate && mandate.venue !== 'paper') {
            pending += 1;
            continue;
          }
        } else {
          const recovered = [];
          let lookupError = false;
          for (let index = 0; index < proposal.orders.length; index += 1) {
            const clientOrderId = `${proposal.id}-${index}`;
            const already = db
              .prepare('SELECT id FROM executions WHERE client_order_id = ?')
              .get(clientOrderId);
            if (already) continue;
            try {
              const fill = await adapter.lookup(proposal.orders[index], {
                clientOrderId,
                now: ts,
                mandate,
              });
              if (fill) recovered.push({ fill, clientOrderId });
            } catch {
              lookupError = true;
            }
          }
          if (lookupError) {
            pending += 1;
            continue;
          }
          if (recovered.length > 0) {
            withTx(db, () => {
              for (const { fill, clientOrderId } of recovered) {
                const inserted = stmt.insertExecution.run(
                  fill.id,
                  proposal.id,
                  proposal.mandateId,
                  fill.orderRef,
                  clientOrderId,
                  fill.symbol,
                  fill.side,
                  fill.notional,
                  fill.fees,
                  fill.price,
                  fill.qty,
                  fill.status,
                  fill.ts,
                );
                if (inserted.changes === 1) applyPosition(proposal.mandateId, fill, ts);
              }
            });
            fills = recovered.length;
          }
        }
      }

      if (fills > 0) {
        db.prepare(`UPDATE proposals SET status = 'executed', decided_at = ? WHERE id = ?`).run(ts, proposal.id);
        ledger(proposal.mandateId, proposal.id, 'commit', proposal.reservedNotional, ts);
        event(
          proposal.mandateId,
          'proposal_reconciled',
          { proposalId: proposal.id, outcome: 'executed', fills },
          ts,
        );
        results.push({ proposalId: proposal.id, outcome: 'executed', fills });
      } else {
        db.prepare(`UPDATE proposals SET status = 'failed', decided_at = ? WHERE id = ?`).run(ts, proposal.id);
        ledger(proposal.mandateId, proposal.id, 'release', proposal.reservedNotional, ts);
        event(proposal.mandateId, 'proposal_reconciled', { proposalId: proposal.id, outcome: 'failed' }, ts);
        results.push({ proposalId: proposal.id, outcome: 'failed' });
      }
    }

    return { reconciled: results.length, pending, results };
  }

  function expireStale() {
    const ts = nowIso();
    const rows = db
      .prepare(
        `SELECT id, mandate_id, reserved_notional FROM proposals
         WHERE status IN ('pending','approved') AND expires_at <= ?`,
      )
      .all(ts);
    const update = db.prepare(`UPDATE proposals SET status = 'expired', decided_at = ? WHERE id = ?`);
    for (const row of rows) {
      update.run(ts, row.id);
      ledger(row.mandate_id, row.id, 'release', row.reserved_notional, ts);
      event(row.mandate_id, 'proposal_expired', { proposalId: row.id }, ts);
    }
    return rows.length;
  }

  async function runAutopilot(input = {}) {
    const proposal = await createProposal(input);
    const mandate = requireMandate(proposal.mandateId);
    if (mandate.automationLevel === 'autonomous') {
      return { mandate, proposal: requireProposal(proposal.id), autoExecuted: proposal.status === 'executed' };
    }
    return { mandate, proposal, autoExecuted: false };
  }

  function listExecutions({ mandateId, limit = 50 } = {}) {
    const rows = mandateId
      ? db.prepare('SELECT * FROM executions WHERE mandate_id = ? ORDER BY ts DESC LIMIT ?').all(mandateId, limit)
      : db.prepare('SELECT * FROM executions ORDER BY ts DESC LIMIT ?').all(limit);
    return rows.map(mapExecution);
  }

  function listPositions(mandateId) {
    return db.prepare('SELECT * FROM positions WHERE mandate_id = ? ORDER BY symbol').all(mandateId).map(mapPosition);
  }

  function listEvents(mandateId, limit = 100) {
    return db
      .prepare('SELECT * FROM mandate_events WHERE mandate_id = ? ORDER BY id DESC LIMIT ?')
      .all(mandateId, limit)
      .map(mapEvent);
  }

  function getSnapshot(mandateId) {
    const mandate = requireMandate(mandateId);
    const profile = requireProfile(mandate.riskProfileId);
    const account = getAccount(mandateId);
    const ts = nowIso();
    const metrics = collectMetrics(mandateId, { at: ts, drawdownBps: account?.drawdownBps ?? 0 });
    return {
      mandate,
      profile,
      account,
      metrics: {
        reservedNotional: metrics.reservedNotional,
        committedTotal: metrics.committedTotal,
        spentToday: metrics.spentToday,
        spentWeek: metrics.spentWeek,
        availableNotional: Math.max(
          mandate.budget.totalNotional - metrics.committedTotal - metrics.reservedNotional,
          0,
        ),
        positionsNotional: metrics.positionsNotional,
        drawdownBps: metrics.drawdownBps,
      },
      positions: listPositions(mandateId),
      proposals: listProposals({ mandateId, limit: 20 }),
      executions: listExecutions({ mandateId, limit: 20 }),
      events: listEvents(mandateId, 50),
    };
  }

  return {
    executors: registry,
    venues: () => registry.describe(),
    riskProfiles: {
      list: () => stmt.profiles.all().map(mapProfile),
      get: requireProfile,
      create: createRiskProfile,
    },
    createMandate,
    getMandate: requireMandate,
    listMandates,
    updateMandate,
    activateMandate,
    pauseMandate,
    resumeMandate,
    haltMandate,
    acknowledgeMandate,
    revokeMandate,
    createProposal,
    previewProposal,
    getProposal: requireProposal,
    listProposals,
    approveProposal,
    rejectProposal,
    executeProposal,
    expireStale,
    runAutopilot,
    listExecutions,
    listPositions,
    listEvents,
    getAccount,
    updateAccount,
    recordPrice,
    getPrice,
    getPriceHistory,
    getQuote,
    recordQuote,
    haltAll,
    idempotent,
    getLedger,
    reconcileStale,
    countExecuting,
    prune,
    stats,
    getSnapshot,
  };
}
