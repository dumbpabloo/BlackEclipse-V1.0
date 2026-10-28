import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createPaperExecutor, createWebhookExecutor, createBinanceSpotExecutor, createExecutorRegistry } from '../src/executor.js';

const order = { symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 };
const NOW = '2026-04-01T00:00:00.000Z';

function assertFill(fill, qty, side = 'buy') {
  assert.equal(typeof fill.id, 'string');
  assert.equal(typeof fill.orderRef, 'string');
  assert.equal(fill.symbol, 'BTC');
  assert.equal(fill.side, side);
  assert.ok(Number.isSafeInteger(fill.price) && fill.price > 0);
  assert.ok(Number.isSafeInteger(fill.qty) && fill.qty > 0);
  assert.ok(Number.isSafeInteger(fill.notional) && fill.notional > 0);
  assert.ok(Number.isSafeInteger(fill.fees) && fill.fees >= 0);
  assert.ok(['filled', 'partial'].includes(fill.status));
  assert.equal(typeof fill.ts, 'string');
  if (qty !== undefined) assert.equal(fill.qty, qty);
}

async function withServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/orders`;
}

async function withRootServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function binanceServer(t, payload) {
  let seen = null;
  const ready = withRootServer(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const params = Object.fromEntries(url.searchParams);
    const signature = params.signature;
    delete params.signature;
    seen = {
      path: url.pathname,
      key: req.headers['x-mbx-apikey'],
      params,
      signature,
      expected: createHmac('sha256', 'api-secret').update(new URLSearchParams(params).toString()).digest('hex'),
    };
    res.writeHead(payload.statusCode ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload.body));
  });
  return ready.then((baseUrl) => ({ baseUrl, seen: () => seen }));
}

test('paper executor satisfies the adapter contract', async () => {
  const fill = await createPaperExecutor().execute(order, { now: NOW });
  assertFill(fill, 10);
  assert.equal(fill.notional, 10_000);
  assert.equal(fill.fees, 10);
});

test('webhook executor signs the payload and satisfies the contract', async (t) => {
  let seen = null;
  const url = await withServer(t, (req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      seen = {
        body: JSON.parse(body),
        signature: req.headers['x-eclipse-signature'],
        timestamp: req.headers['x-eclipse-timestamp'],
        expected: `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`,
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ orderRef: 'A-1', qty: 10, price: 1_000, fees: 10, status: 'filled' }));
    });
  });

  const executor = createWebhookExecutor({ url, secret: 's3cret' });
  const fill = await executor.execute(order, { now: NOW, clientOrderId: 'client-1' });
  assertFill(fill, 10);
  assert.equal(fill.orderRef, 'A-1');
  assert.equal(seen.signature, seen.expected);
  assert.ok(seen.timestamp);
  assert.equal(seen.body.clientOrderId, 'client-1');
  assert.equal(seen.body.order.symbol, 'BTC');
});

test('webhook executor rejects malformed broker fills', async (t) => {
  const url = await withServer(t, (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ orderRef: 'bad', qty: 0, price: 1_000 }));
  });
  const executor = createWebhookExecutor({ url });
  await assert.rejects(() => executor.execute(order, { now: NOW }), { code: 'broker_invalid_response' });
});

test('webhook executor surfaces broker HTTP failures', async (t) => {
  const url = await withServer(t, (req, res) => {
    req.resume();
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'down' }));
  });
  const executor = createWebhookExecutor({ url });
  await assert.rejects(() => executor.execute(order, { now: NOW }), { code: 'broker_rejected' });
});

test('binance spot adapter signs and maps a market buy', async (t) => {
  const { baseUrl, seen } = await binanceServer(t, {
    body: {
      orderId: 12345,
      status: 'FILLED',
      executedQty: '10',
      cummulativeQuoteQty: '100.00',
      transactTime: 1_770_000_000_000,
      fills: [{ commission: '0.10', commissionAsset: 'USDT' }],
    },
  });
  const executor = createBinanceSpotExecutor({
    apiKey: 'api-key',
    apiSecret: 'api-secret',
    baseUrl,
  });
  const fill = await executor.execute(order, { now: NOW, clientOrderId: 'client-1' });
  assertFill(fill, 10);
  assert.equal(fill.notional, 10_000);
  assert.equal(fill.fees, 10);
  assert.equal(fill.price, 1_000);
  assert.equal(fill.orderRef, '12345');
  assert.equal(fill.status, 'filled');

  const request = seen();
  assert.equal(request.path, '/api/v3/order');
  assert.equal(request.key, 'api-key');
  assert.equal(request.params.symbol, 'BTCUSDT');
  assert.equal(request.params.side, 'BUY');
  assert.equal(request.params.type, 'MARKET');
  assert.equal(request.params.quoteOrderQty, '100');
  assert.equal(request.params.newClientOrderId, 'client-1');
  assert.ok(request.params.timestamp);
  assert.equal(request.signature, request.expected);
});

test('binance spot adapter sends base quantity on sells', async (t) => {
  const { baseUrl, seen } = await binanceServer(t, {
    body: {
      orderId: 777,
      status: 'FILLED',
      executedQty: '5',
      cummulativeQuoteQty: '50.00',
      fills: [{ commission: '0.05', commissionAsset: 'USDT' }],
    },
  });
  const executor = createBinanceSpotExecutor({ apiKey: 'k', apiSecret: 'api-secret', baseUrl });
  const fill = await executor.execute(
    { symbol: 'BTC', side: 'sell', notional: 5_000, price: 1_000 },
    { now: NOW },
  );
  assertFill(fill, 5, 'sell');
  assert.equal(fill.notional, 5_000);
  const request = seen();
  assert.equal(request.params.side, 'SELL');
  assert.equal(request.params.quantity, '5');
  assert.equal(request.params.quoteOrderQty, undefined);
  assert.equal(request.signature, request.expected);
});

test('binance spot adapter maps exchange errors', async (t) => {
  const { baseUrl } = await binanceServer(t, {
    statusCode: 400,
    body: { code: -2010, msg: 'Account has insufficient balance' },
  });
  const executor = createBinanceSpotExecutor({ apiKey: 'k', apiSecret: 's', baseUrl });
  await assert.rejects(
    () => executor.execute(order, { now: NOW }),
    (error) => error.code === 'broker_rejected' && /-2010/.test(error.message),
  );
});

test('binance spot adapter enforces exchange filters before submitting', async (t) => {
  let orderPosts = 0;
  const baseUrl = await withRootServer(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/v3/exchangeInfo') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          symbols: [
            {
              symbol: 'BTCUSDT',
              filters: [
                { filterType: 'LOT_SIZE', stepSize: '0.00001', minQty: '0.00001' },
                { filterType: 'NOTIONAL', notional: '10' },
              ],
            },
          ],
        }),
      );
      return;
    }
    orderPosts += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ orderId: 1, status: 'FILLED', executedQty: '1', cummulativeQuoteQty: '1' }));
  });
  const executor = createBinanceSpotExecutor({ apiKey: 'k', apiSecret: 's', baseUrl });
  await assert.rejects(
    () =>
      executor.execute(
        { symbol: 'BTC', side: 'buy', notional: 500, price: 1_000 },
        { now: NOW },
      ),
    { code: 'order_below_exchange_minimum' },
  );
  assert.equal(orderPosts, 0);
});

test('binance spot adapter looks up an order by client id', async (t) => {
  let seen = null;
  const baseUrl = await withRootServer(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/v3/exchangeInfo') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ symbols: [] }));
      return;
    }
    const params = Object.fromEntries(url.searchParams);
    const signature = params.signature;
    delete params.signature;
    seen = {
      params,
      signature,
      expected: createHmac('sha256', 's').update(new URLSearchParams(params).toString()).digest('hex'),
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        orderId: 555,
        status: 'FILLED',
        executedQty: '10',
        cummulativeQuoteQty: '100.00',
        fills: [{ commission: '0.10', commissionAsset: 'USDT' }],
      }),
    );
  });
  const executor = createBinanceSpotExecutor({ apiKey: 'k', apiSecret: 's', baseUrl });
  const fill = await executor.lookup(
    { symbol: 'BTC', side: 'buy', notional: 10_000, price: 1_000 },
    { clientOrderId: 'proposal-0', now: NOW },
  );
  assertFill(fill, 10);
  assert.equal(fill.orderRef, '555');
  assert.equal(seen.params.origClientOrderId, 'proposal-0');
  assert.equal(seen.params.symbol, 'BTCUSDT');
  assert.equal(seen.signature, seen.expected);
});

test('binance spot adapter reports exhausted rate limits', async (t) => {
  const baseUrl = await withRootServer(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/v3/exchangeInfo') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ symbols: [] }));
      return;
    }
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
    res.end(JSON.stringify({ code: -1003, msg: 'Too many requests' }));
  });
  const executor = createBinanceSpotExecutor({
    apiKey: 'k',
    apiSecret: 's',
    baseUrl,
    maxRetries: 0,
  });
  await assert.rejects(
    () => executor.execute(order, { now: NOW }),
    { code: 'broker_rate_limited' },
  );
});

test('registry describes venues and rejects unknown ones', () => {
  const registry = createExecutorRegistry();
  registry.register(
    'live',
    createWebhookExecutor({ url: 'http://127.0.0.1:1/orders', venue: 'live' }),
  );
  const described = registry.describe();
  assert.deepEqual(
    described.map((entry) => entry.name).sort(),
    ['live', 'paper'],
  );
  assert.equal(described.find((entry) => entry.name === 'paper').kind, 'paper');
  assert.equal(described.find((entry) => entry.name === 'live').kind, 'webhook');
  assert.throws(() => registry.get('nyse'), { code: 'unknown_venue' });
});
