import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createService } from './service.js';
import { createExecutorRegistry, createWebhookExecutor, createBinanceSpotExecutor } from './executor.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dbPath = process.env.ECLIPSE_DB || resolve(root, 'data', 'eclipse.db');
if (dbPath !== ':memory:') {
  mkdirSync(dirname(dbPath), { recursive: true });
}

const db = openDatabase(dbPath);
const executors = createExecutorRegistry();
if (process.env.ECLIPSE_BROKER_URL) {
  const venue = process.env.ECLIPSE_BROKER_VENUE || 'live';
  executors.register(
    venue,
    createWebhookExecutor({
      url: process.env.ECLIPSE_BROKER_URL,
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
  globalExposureCap: Number(process.env.ECLIPSE_GLOBAL_EXPOSURE_CAP || 0),
  requireQuotes: process.env.ECLIPSE_REQUIRE_QUOTES === '1',
  maxQuoteAgeMs: Number(process.env.ECLIPSE_MAX_QUOTE_AGE_MS || 60_000),
});

const expiryTimer = setInterval(async () => {
  try {
    service.expireStale();
    await service.reconcileStale({
      olderThanMs: Number(process.env.ECLIPSE_STALE_EXECUTION_MS || 300_000),
    });
    service.prune({
      pricesOlderThanMs: Number(process.env.ECLIPSE_PRICE_RETENTION_MS || 7 * 86_400_000),
      idempotencyOlderThanMs: Number(process.env.ECLIPSE_IDEMPOTENCY_RETENTION_MS || 7 * 86_400_000),
      eventsOlderThanMs: Number(process.env.ECLIPSE_EVENT_RETENTION_MS || 0),
    });
  } catch {}
}, Number(process.env.ECLIPSE_TICK_MS || 15_000));
if (typeof expiryTimer.unref === 'function') expiryTimer.unref();

const orderSchema = {
  type: 'object',
  properties: {
    symbol: { type: 'string', description: 'Ticker symbol, e.g. BTC' },
    side: { type: 'string', enum: ['buy', 'sell'] },
    notional: { type: 'integer', minimum: 1, description: 'Order notional in minor units (cents)' },
    price: { type: 'integer', minimum: 1, description: 'Reference price in minor units (cents)' },
  },
  required: ['symbol', 'side', 'notional', 'price'],
  additionalProperties: false,
};

const budgetSchema = {
  type: 'object',
  properties: {
    totalNotional: { type: 'integer', minimum: 1, description: 'Lifetime budget in minor units' },
    perTradeCap: { type: 'integer', minimum: 1 },
    dailyCap: { type: 'integer', minimum: 1 },
    weeklyCap: { type: 'integer', minimum: 1 },
    maxOpenPositions: { type: 'integer', minimum: 1 },
  },
  required: ['totalNotional'],
};

const accountSchema = {
  type: 'object',
  properties: {
    equity: { type: 'integer', minimum: 0, description: 'Account equity in minor units' },
    cash: { type: 'integer', minimum: 0, description: 'Available cash in minor units' },
    drawdownBps: { type: 'integer', minimum: 0, description: 'Current drawdown in basis points' },
  },
};

const tools = [
  {
    name: 'mandate_list',
    description: 'List all mandates, optionally filtered by status.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['draft', 'active', 'paused', 'halted', 'revoked'] } },
    },
  },
  {
    name: 'mandate_get',
    description: 'Fetch a mandate by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'mandate_create',
    description:
      'Create a draft mandate. Budgets are integers in minor units. Automation levels: propose_only, confirm_then_execute, autonomous.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        automationLevel: { type: 'string', enum: ['propose_only', 'confirm_then_execute', 'autonomous'] },
        riskProfileId: { type: 'string', description: 'conservative, balanced, aggressive, or a custom id' },
        venue: { type: 'string' },
        assetAllowlist: { type: 'array', items: { type: 'string' } },
        budget: budgetSchema,
        flattenOnPause: { type: 'boolean' },
        confirmAutonomy: { type: 'boolean', description: 'Required true to create an autonomous mandate' },
      },
      required: ['name', 'assetAllowlist', 'budget'],
    },
  },
  {
    name: 'mandate_update',
    description: 'Update a mandate. Bumps the version and cancels open proposals.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        automationLevel: { type: 'string', enum: ['propose_only', 'confirm_then_execute', 'autonomous'] },
        riskProfileId: { type: 'string' },
        venue: { type: 'string' },
        assetAllowlist: { type: 'array', items: { type: 'string' } },
        budget: budgetSchema,
        flattenOnPause: { type: 'boolean' },
        confirmAutonomy: { type: 'boolean', description: 'Required true to enable autonomous mode' },
      },
      required: ['id'],
    },
  },
  {
    name: 'mandate_activate',
    description: 'Activate a draft mandate. Requires a non-empty asset allowlist.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'mandate_pause',
    description: 'Pause an active mandate. Cancels open proposals and blocks execution.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        reason: { type: 'string' },
        flatten: { type: 'boolean', description: 'Request closing open positions' },
      },
      required: ['id'],
    },
  },
  {
    name: 'mandate_resume',
    description: 'Resume a paused mandate.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'mandate_halt',
    description: 'Halt a mandate after a risk breach. Requires acknowledge before resuming.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'mandate_acknowledge',
    description: 'Acknowledge a halted mandate and return it to active.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, note: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'mandate_revoke',
    description: 'Permanently revoke a mandate.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'mandate_snapshot',
    description: 'Get budget usage, positions, proposals, executions and events for a mandate.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'mandate_events',
    description: 'List recent audit events for a mandate.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, limit: { type: 'integer', minimum: 1 } },
      required: ['id'],
    },
  },
  {
    name: 'proposal_preview',
    description: 'Validate orders against a mandate without creating a proposal.',
    inputSchema: {
      type: 'object',
      properties: {
        mandateId: { type: 'string' },
        orders: { type: 'array', items: orderSchema, minItems: 1 },
        account: accountSchema,
      },
      required: ['mandateId', 'orders'],
    },
  },
  {
    name: 'proposal_create',
    description:
      'Create a proposal. In propose_only it waits for approval; confirm_then_execute executes on approval; autonomous executes immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        mandateId: { type: 'string' },
        orders: { type: 'array', items: orderSchema, minItems: 1 },
        rationale: { type: 'string' },
        ttl: { type: 'integer', minimum: 1, description: 'Proposal lifetime in milliseconds' },
        account: accountSchema,
      },
      required: ['mandateId', 'orders'],
    },
  },
  {
    name: 'autopilot_run',
    description: 'Run one autopilot cycle for a mandate using the supplied orders.',
    inputSchema: {
      type: 'object',
      properties: {
        mandateId: { type: 'string' },
        orders: { type: 'array', items: orderSchema, minItems: 1 },
        rationale: { type: 'string' },
        ttl: { type: 'integer', minimum: 1 },
        account: accountSchema,
      },
      required: ['mandateId', 'orders'],
    },
  },
  {
    name: 'proposal_list',
    description: 'List proposals, optionally by mandate or status.',
    inputSchema: {
      type: 'object',
      properties: {
        mandateId: { type: 'string' },
        status: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
    },
  },
  {
    name: 'proposal_get',
    description: 'Fetch a proposal by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'proposal_approve',
    description: 'Approve a pending proposal. In propose_only pass execute=true to fill it.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        execute: { type: 'boolean' },
        actor: { type: 'string' },
      },
      required: ['id'],
    },
  },
  {
    name: 'proposal_reject',
    description: 'Reject a pending or approved proposal.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' }, actor: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'proposal_execute',
    description: 'Execute an approved proposal.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'mandate_account_get',
    description: 'Get the tracked equity, cash, peak and drawdown snapshot for a mandate.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'mandate_account_update',
    description:
      'Update tracked equity and cash. Auto-halts an active mandate when drawdown exceeds the risk profile limit. Amounts are minor units.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        equity: { type: 'integer', minimum: 0 },
        cash: { type: 'integer', minimum: 0 },
      },
      required: ['id', 'equity'],
    },
  },
  {
    name: 'mandate_ledger',
    description: 'List the append-only budget ledger entries for a mandate.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, limit: { type: 'integer', minimum: 1 } },
      required: ['id'],
    },
  },
  {
    name: 'kill_switch',
    description: 'Halt every active and paused mandate immediately.',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
    },
  },
  {
    name: 'market_record_price',
    description: 'Record a mark price for a symbol. Updates positions and triggers stop-loss checks.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        price: { type: 'integer', minimum: 1, description: 'Price in minor units' },
        ts: { type: 'string' },
      },
      required: ['symbol', 'price'],
    },
  },
  {
    name: 'market_get_price',
    description: 'Get the latest recorded price for a symbol, or its history.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        history: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1 },
      },
      required: ['symbol'],
    },
  },
  {
    name: 'market_record_quote',
    description: 'Record a top-of-book quote used for spread, liquidity and slippage checks.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        bid: { type: 'integer', minimum: 1 },
        ask: { type: 'integer', minimum: 1 },
        bidSize: { type: 'integer', minimum: 0 },
        askSize: { type: 'integer', minimum: 0 },
      },
      required: ['symbol', 'bid', 'ask'],
    },
  },
  {
    name: 'market_get_quote',
    description: 'Get the latest top-of-book quote for a symbol.',
    inputSchema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
  },
  {
    name: 'reconcile_executions',
    description: 'Resolve proposals stuck in executing state after a crash or restart.',
    inputSchema: {
      type: 'object',
      properties: { olderThanMs: { type: 'integer', minimum: 0 } },
    },
  },
  {
    name: 'venue_list',
    description: 'List registered execution venues and their adapter kinds.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'system_stats',
    description: 'Runtime counters for mandates, proposals, executions and storage.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'risk_profile_list',
    description: 'List available risk profiles.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'risk_profile_create',
    description: 'Create a custom risk profile from a preset with overrides.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        preset: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
        overrides: { type: 'object' },
      },
    },
  },
];

const handlers = {
  mandate_list: (args) => service.listMandates({ status: args.status }),
  mandate_get: (args) => service.getMandate(args.id),
  mandate_create: (args) => service.createMandate(args),
  mandate_update: ({ id, ...patch }) => service.updateMandate(id, patch),
  mandate_activate: (args) => service.activateMandate(args.id),
  mandate_pause: (args) => service.pauseMandate(args.id, { reason: args.reason, flatten: args.flatten }),
  mandate_resume: (args) => service.resumeMandate(args.id, { reason: args.reason }),
  mandate_halt: (args) => service.haltMandate(args.id, { reason: args.reason }),
  mandate_acknowledge: (args) => service.acknowledgeMandate(args.id, { note: args.note }),
  mandate_revoke: (args) => service.revokeMandate(args.id, { reason: args.reason }),
  mandate_snapshot: (args) => service.getSnapshot(args.id),
  mandate_events: (args) => service.listEvents(args.id, args.limit),
  proposal_preview: (args) => service.previewProposal(args),
  proposal_create: (args) => service.createProposal(args),
  autopilot_run: (args) => service.runAutopilot(args),
  proposal_list: (args) => service.listProposals(args),
  proposal_get: (args) => service.getProposal(args.id),
  proposal_approve: (args) =>
    service.approveProposal(args.id, { execute: args.execute, actor: args.actor ?? 'agent' }),
  proposal_reject: (args) =>
    service.rejectProposal(args.id, { reason: args.reason, actor: args.actor ?? 'agent' }),
  proposal_execute: (args) => service.executeProposal(args.id),
  mandate_account_get: (args) => service.getAccount(args.id),
  mandate_account_update: (args) => service.updateAccount(args.id, { equity: args.equity, cash: args.cash }),
  mandate_ledger: (args) => service.getLedger(args.id, args.limit),
  kill_switch: (args) => service.haltAll({ reason: args.reason }),
  market_record_price: (args) => service.recordPrice(args.symbol, args.price, args.ts),
  market_get_price: (args) =>
    args.history ? service.getPriceHistory(args.symbol, args.limit) : service.getPrice(args.symbol),
  market_record_quote: (args) => service.recordQuote(args.symbol, args),
  market_get_quote: (args) => service.getQuote(args.symbol),
  reconcile_executions: (args) => service.reconcileStale({ olderThanMs: args.olderThanMs }),
  venue_list: () => service.venues(),
  system_stats: () => service.stats(),
  risk_profile_list: () => service.riskProfiles.list(),
  risk_profile_create: (args) => service.riskProfiles.create(args),
};

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  write({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
  write({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

async function handle(message) {
  if (message.method === undefined) return;
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  if (method === 'initialize') {
    if (isNotification) return;
    reply(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'eclipse-mandates', version: '0.1.0' },
    });
    return;
  }
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) return;
  if (method === 'ping') {
    if (!isNotification) reply(id, {});
    return;
  }
  if (method === 'tools/list') {
    if (!isNotification) reply(id, { tools });
    return;
  }
  if (method === 'tools/call') {
    if (isNotification) return;
    const name = params?.name;
    const args = params?.arguments ?? {};
    const handler = handlers[name];
    if (!handler) {
      replyError(id, -32602, `unknown tool ${name}`);
      return;
    }
    try {
      const key = args.idempotencyKey;
      const clean = { ...args };
      if (key !== undefined) delete clean.idempotencyKey;
      const invoke = () => handler(clean);
      const result = key ? await service.idempotent(String(key), invoke) : await invoke();
      reply(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result === undefined ? null : result,
      });
    } catch (error) {
      const payload = {
        code: error.code ?? 'error',
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      };
      reply(id, {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError: true,
      });
    }
    return;
  }
  if (!isNotification) replyError(id, -32601, `unknown method ${method}`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) {
      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        replyError(null, -32700, `parse error: ${error.message}`);
        index = buffer.indexOf('\n');
        continue;
      }
      handle(message).catch((error) => replyError(message.id ?? null, -32603, error.message));
    }
    index = buffer.indexOf('\n');
  }
});

process.stdin.on('end', () => {
  db.close();
  process.exit(0);
});
