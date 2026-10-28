import { createHmac } from 'node:crypto';
import { AppError } from './errors.js';
import { newId } from './db.js';

export function createPaperExecutor({ feeBps = 10 } = {}) {
  return {
    kind: 'paper',
    execute(order, { now } = {}) {
      const qty = Math.floor(order.notional / order.price);
      if (qty <= 0) {
        throw new AppError('order_too_small', 'Order notional is smaller than one unit at the given price', 422, {
          symbol: order.symbol,
          notional: order.notional,
          price: order.price,
        });
      }
      const filledNotional = qty * order.price;
      const fees = Math.ceil((filledNotional * feeBps) / 10_000);
      return {
        id: newId(),
        orderRef: `paper_${newId()}`,
        symbol: order.symbol,
        side: order.side,
        price: order.price,
        qty,
        notional: filledNotional,
        fees,
        status: 'filled',
        ts: now || new Date().toISOString(),
      };
    },
  };
}

function normalizeFill(order, payload, { now, feeBps = 0 } = {}) {
  const price = payload.price ?? order.price;
  const qty = payload.qty;
  const filledNotional =
    payload.filledNotional ?? payload.notional ?? (Number.isSafeInteger(qty) ? qty * price : null);
  const fees = payload.fees ?? Math.ceil(((filledNotional ?? 0) * feeBps) / 10_000);
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new AppError('broker_invalid_response', 'broker must return a positive integer qty', 502, {
      payload,
    });
  }
  if (!Number.isSafeInteger(filledNotional) || filledNotional <= 0) {
    throw new AppError('broker_invalid_response', 'broker must return a positive integer notional', 502, {
      payload,
    });
  }
  if (!Number.isSafeInteger(fees) || fees < 0) {
    throw new AppError('broker_invalid_response', 'broker must return a non-negative integer fees', 502, {
      payload,
    });
  }
  if (!Number.isSafeInteger(price) || price <= 0) {
    throw new AppError('broker_invalid_response', 'broker must return a positive integer price', 502, {
      payload,
    });
  }
  return {
    id: newId(),
    orderRef:
      typeof payload.orderRef === 'string' && payload.orderRef ? payload.orderRef : `live_${newId()}`,
    symbol: order.symbol,
    side: order.side,
    price,
    qty,
    notional: filledNotional,
    fees,
    status: payload.status === 'partial' ? 'partial' : 'filled',
    ts: now || new Date().toISOString(),
  };
}

export function createWebhookExecutor({
  url,
  token = '',
  secret = '',
  lookupUrl = '',
  venue = 'live',
  timeoutMs = 10_000,
  feeBps = 0,
} = {}) {
  if (!url) throw new Error('createWebhookExecutor requires a url');
  return {
    kind: 'webhook',
    venue,
    async execute(order, { now, mandate, clientOrderId } = {}) {
      const body = JSON.stringify({
        order,
        mandate: mandate ? { id: mandate.id, name: mandate.name, venue: mandate.venue } : null,
        clientOrderId: clientOrderId ?? null,
        ts: now,
      });
      const headers = {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      };
      if (secret) {
        headers['x-eclipse-timestamp'] = String(Date.now());
        headers['x-eclipse-signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
      } catch (error) {
        throw new AppError('broker_unreachable', `broker request failed: ${error.message}`, 502, { url });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        throw new AppError('broker_rejected', `broker returned HTTP ${response.status}`, 502, {
          url,
          status: response.status,
        });
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new AppError('broker_invalid_response', 'broker response was not valid JSON', 502, { url });
      }
      return normalizeFill(order, payload, { now, feeBps });
    },
    ...(lookupUrl
      ? {
          async lookup(order, { clientOrderId, now } = {}) {
            const target = new URL(lookupUrl);
            target.searchParams.set('symbol', order.symbol);
            if (clientOrderId) target.searchParams.set('clientOrderId', clientOrderId);
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            let response;
            try {
              response = await fetch(target, {
                headers: token ? { authorization: `Bearer ${token}` } : {},
                signal: controller.signal,
              });
            } catch (error) {
              throw new AppError('broker_unreachable', `broker lookup failed: ${error.message}`, 502, {
                url: lookupUrl,
              });
            } finally {
              clearTimeout(timer);
            }
            if (response.status === 404) return null;
            if (!response.ok) {
              throw new AppError('broker_unreachable', `broker lookup returned HTTP ${response.status}`, 502, {
                url: lookupUrl,
                status: response.status,
              });
            }
            const payload = await response.json().catch(() => null);
            if (!payload) {
              throw new AppError('broker_invalid_response', 'lookup response was not valid JSON', 502);
            }
            if (['open', 'pending', 'new', 'unfilled'].includes(payload.status)) return null;
            if (payload.qty === undefined || payload.qty === 0) return null;
            return normalizeFill(order, payload, { now, feeBps });
          },
        }
      : {}),
  };
}

function formatDecimal(value, decimals) {
  if (!Number.isFinite(value)) return '0';
  const fixed = value.toFixed(decimals);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

export function createBinanceSpotExecutor({
  apiKey,
  apiSecret,
  baseUrl = 'https://api.binance.com',
  venue = 'binance',
  quoteAsset = 'USDT',
  quoteScale = 100,
  quoteDecimals = 2,
  baseDecimals = 8,
  symbolMap = {},
  recvWindow = 5_000,
  timeoutMs = 10_000,
  maxRetries = 2,
  filtersTtlMs = 3_600_000,
} = {}) {
  if (!apiKey || !apiSecret) throw new Error('createBinanceSpotExecutor requires apiKey and apiSecret');
  const filterCache = new Map();

  function symbolFor(symbol) {
    return symbolMap[symbol] || `${symbol}${quoteAsset}`;
  }

  function clientIdFor(clientOrderId) {
    return String(clientOrderId ?? '')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 36);
  }

  async function symbolFilters(symbol) {
    const cached = filterCache.get(symbol);
    if (cached && Date.now() - cached.at < filtersTtlMs) return cached.filters;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}/api/v3/exchangeInfo?symbol=${encodeURIComponent(symbol)}`, {
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const info = await response.json();
      const entry = Array.isArray(info.symbols)
        ? info.symbols.find((item) => item.symbol === symbol)
        : null;
      if (!entry) return null;
      const filters = { stepSize: 0, minQty: 0, minNotional: 0 };
      for (const filter of entry.filters ?? []) {
        if (filter.filterType === 'LOT_SIZE') {
          filters.stepSize = Number(filter.stepSize) || 0;
          filters.minQty = Number(filter.minQty) || 0;
        }
        if (filter.filterType === 'NOTIONAL') {
          filters.minNotional = Number(filter.notional) || filters.minNotional;
        }
        if (filter.filterType === 'MIN_NOTIONAL') {
          filters.minNotional = Number(filter.minNotional) || filters.minNotional;
        }
      }
      filterCache.set(symbol, { at: Date.now(), filters });
      return filters;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function mapFill(order, payload, now) {
    const executed = Number(payload.executedQty);
    const quote = Number(payload.cummulativeQuoteQty);
    const qty = Math.floor(executed);
    const notional = Math.round(quote * quoteScale);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      throw new AppError('broker_invalid_response', 'binance returned a sub-unit fill', 502, {
        venue,
        executedQty: payload.executedQty,
      });
    }
    if (!Number.isSafeInteger(notional) || notional <= 0) {
      throw new AppError('broker_invalid_response', 'binance returned an invalid notional', 502, {
        venue,
        cummulativeQuoteQty: payload.cummulativeQuoteQty,
      });
    }
    const fills = Array.isArray(payload.fills) ? payload.fills : [];
    let fees = 0;
    for (const fill of fills) {
      const commission = Number(fill.commission) || 0;
      if (fill.commissionAsset === quoteAsset) fees += commission * quoteScale;
      else if (fill.commissionAsset === order.symbol) fees += commission * order.price;
    }
    return {
      id: newId(),
      orderRef: String(payload.orderId ?? newId()),
      symbol: order.symbol,
      side: order.side,
      price: Math.max(1, Math.round(notional / qty)),
      qty,
      notional,
      fees: Math.round(fees),
      status: payload.status === 'PARTIALLY_FILLED' ? 'partial' : 'filled',
      ts: now || new Date(Number(payload.transactTime) || Date.now()).toISOString(),
    };
  }

  async function signedRequest(path, paramsBuilder, method = 'POST') {
    let response = null;
    let payload = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const query = paramsBuilder().toString();
      const signature = createHmac('sha256', apiSecret).update(query).digest('hex');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        response = await fetch(`${baseUrl}${path}?${query}&signature=${signature}`, {
          method,
          headers: { 'X-MBX-APIKEY': apiKey },
          signal: controller.signal,
        });
      } catch (error) {
        throw new AppError('broker_unreachable', `binance request failed: ${error.message}`, 502, {
          venue,
        });
      } finally {
        clearTimeout(timer);
      }
      payload = await response.json().catch(() => null);
      if ((response.status === 429 || response.status === 418) && attempt < maxRetries) {
        const retryAfter = Number(response.headers.get('retry-after')) || 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, 10) * 1_000));
        continue;
      }
      break;
    }
    return { response, payload };
  }

  return {
    kind: 'binance-spot',
    venue,
    async execute(order, { now, clientOrderId } = {}) {
      const symbol = symbolFor(order.symbol);
      const filters = await symbolFilters(symbol);
      if (order.side === 'buy') {
        const quoteQty = order.notional / quoteScale;
        if (filters?.minNotional > 0 && quoteQty < filters.minNotional) {
          throw new AppError(
            'order_below_exchange_minimum',
            `binance minimum notional is ${filters.minNotional} ${quoteAsset}`,
            422,
            { symbol, quoteQty, minNotional: filters.minNotional },
          );
        }
      } else {
        const quantity = order.notional / order.price;
        if (filters?.minQty > 0 && quantity < filters.minQty) {
          throw new AppError(
            'order_below_exchange_minimum',
            `binance minimum quantity is ${filters.minQty}`,
            422,
            { symbol, quantity, minQty: filters.minQty },
          );
        }
        if (filters?.stepSize > 0) {
          const steps = quantity / filters.stepSize;
          if (Math.abs(steps - Math.round(steps)) > 1e-9) {
            throw new AppError(
              'order_step_mismatch',
              `quantity must be a multiple of ${filters.stepSize}`,
              422,
              { symbol, quantity, stepSize: filters.stepSize },
            );
          }
        }
      }

      const { response, payload } = await signedRequest('/api/v3/order', () => {
        const params = new URLSearchParams();
        params.set('symbol', symbol);
        params.set('side', order.side === 'sell' ? 'SELL' : 'BUY');
        params.set('type', 'MARKET');
        params.set('recvWindow', String(recvWindow));
        params.set('timestamp', String(Date.now()));
        if (order.side === 'buy') {
          params.set('quoteOrderQty', formatDecimal(order.notional / quoteScale, quoteDecimals));
        } else {
          params.set('quantity', formatDecimal(order.notional / order.price, baseDecimals));
        }
        const clientId = clientIdFor(clientOrderId);
        if (clientId) params.set('newClientOrderId', clientId);
        return params;
      });

      if (response.status === 429 || response.status === 418) {
        throw new AppError('broker_rate_limited', 'binance rate limit exceeded', 503, { venue });
      }
      if (!response.ok || (payload && payload.code !== undefined)) {
        const reason = payload?.msg ? `${payload.code}: ${payload.msg}` : `HTTP ${response.status}`;
        throw new AppError('broker_rejected', `binance rejected the order (${reason})`, 502, {
          venue,
          payload,
        });
      }
      if (payload.status !== 'FILLED' && payload.status !== 'PARTIALLY_FILLED') {
        throw new AppError('broker_rejected', `binance order not filled: ${payload.status}`, 502, {
          venue,
          payload,
        });
      }
      return mapFill(order, payload, now);
    },
    async lookup(order, { clientOrderId, now } = {}) {
      const clientId = clientIdFor(clientOrderId);
      if (!clientId) return null;
      const { response, payload } = await signedRequest(
        '/api/v3/order',
        () => {
          const params = new URLSearchParams();
          params.set('symbol', symbolFor(order.symbol));
          params.set('origClientOrderId', clientId);
          params.set('recvWindow', String(recvWindow));
          params.set('timestamp', String(Date.now()));
          return params;
        },
        'GET',
      );
      if (response.status === 404 || payload?.code === -2013) return null;
      if (!response.ok || (payload && payload.code !== undefined)) {
        throw new AppError('broker_unreachable', 'binance order lookup failed', 502, {
          venue,
          payload,
        });
      }
      if (!payload || payload.status === 'NEW') return null;
      if (!(Number(payload.executedQty) > 0)) return null;
      return mapFill(order, payload, now);
    },
  };
}

export function createExecutorRegistry({ defaultVenue = 'paper', paper } = {}) {
  const adapters = new Map();
  const fallback = paper ?? createPaperExecutor();
  adapters.set('paper', fallback);
  return {
    defaultVenue,
    register(name, adapter) {
      if (typeof adapter?.execute !== 'function') {
        throw new Error(`executor for ${name} must implement execute()`);
      }
      adapters.set(name, adapter);
      return this;
    },
    has(name) {
      return adapters.has(name);
    },
    get(name) {
      const venue = name ?? defaultVenue;
      const adapter = adapters.get(venue);
      if (!adapter) {
        throw new AppError('unknown_venue', `no executor registered for venue ${venue}`, 400, {
          venue,
          known: [...adapters.keys()],
        });
      }
      return adapter;
    },
    list() {
      return [...adapters.keys()];
    },
    describe() {
      return [...adapters.entries()].map(([name, adapter]) => ({
        name,
        kind: adapter.kind ?? 'custom',
        venue: adapter.venue ?? name,
      }));
    },
  };
}
