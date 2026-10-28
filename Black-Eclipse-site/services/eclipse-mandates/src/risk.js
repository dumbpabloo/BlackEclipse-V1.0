import { AppError } from './errors.js';
import { minor, positiveMinor } from './money.js';

const SIDES = new Set(['buy', 'sell']);

function normalizeOrder(order, index) {
  if (!order || typeof order !== 'object') {
    throw new AppError('invalid_order', `order ${index} must be an object`, 400, { index });
  }
  const symbol = typeof order.symbol === 'string' ? order.symbol.trim().toUpperCase() : '';
  if (!symbol) {
    throw new AppError('invalid_order', `order ${index} requires a symbol`, 400, { index });
  }
  if (!SIDES.has(order.side)) {
    throw new AppError('invalid_order', `order ${index} side must be buy or sell`, 400, { index });
  }
  return {
    symbol,
    side: order.side,
    notional: positiveMinor(order.notional, `orders[${index}].notional`),
    price: positiveMinor(order.price, `orders[${index}].price`),
  };
}

export function normalizeOrders(orders) {
  if (!Array.isArray(orders) || orders.length === 0) {
    throw new AppError('invalid_orders', 'orders must be a non-empty array', 400);
  }
  return orders.map(normalizeOrder);
}

export function evaluate({ mandate, profile, orders, metrics, account = null }) {
  const violations = [];
  const push = (code, message, details = undefined) => violations.push({ code, message, details });

  const normalized = orders.map((order, index) => {
    try {
      return normalizeOrder(order, index);
    } catch (error) {
      push(error.code, error.message, { index });
      return null;
    }
  });

  const validOrders = normalized.filter(Boolean);
  const totalNotional = validOrders
    .filter((order) => order.side === 'buy')
    .reduce((sum, order) => sum + order.notional, 0);
  const sellNotional = validOrders
    .filter((order) => order.side === 'sell')
    .reduce((sum, order) => sum + order.notional, 0);

  if (validOrders.length === 0) {
    return { ok: false, violations, totals: { notional: 0, sellNotional: 0 } };
  }

  const allowlist = new Set(mandate.assetAllowlist);
  for (const order of validOrders) {
    if (allowlist.size > 0 && !allowlist.has(order.symbol)) {
      push('symbol_not_allowed', `${order.symbol} is not in the mandate allowlist`, { symbol: order.symbol });
    }
    const perTradeCap = Math.min(mandate.budget.perTradeCap, profile.perTradeCap);
    if (order.side === 'buy' && order.notional > perTradeCap) {
      push('per_trade_cap_exceeded', `${order.symbol} order exceeds the per-trade cap`, {
        symbol: order.symbol,
        notional: order.notional,
        cap: perTradeCap,
      });
    }
  }

  if (metrics.quotes) {
    for (const order of validOrders) {
      const quote = metrics.quotes[order.symbol];
      if (!quote) {
        if (metrics.requireQuotes) {
          push('quote_unavailable', `no quote recorded for ${order.symbol}`, { symbol: order.symbol });
        }
        continue;
      }
      if (metrics.maxQuoteAgeMs > 0 && metrics.now) {
        const age = Date.parse(metrics.now) - Date.parse(quote.updatedAt);
        if (Number.isFinite(age) && age > metrics.maxQuoteAgeMs) {
          push('stale_quote', `${order.symbol} quote is stale`, {
            symbol: order.symbol,
            ageMs: age,
            maxAgeMs: metrics.maxQuoteAgeMs,
          });
          continue;
        }
      }
      const mid = Math.floor((quote.bid + quote.ask) / 2);
      if (mid <= 0) continue;
      const spreadBps = Math.floor(((quote.ask - quote.bid) * 10_000) / mid);
      if (spreadBps > profile.maxSpreadBps) {
        push('spread_too_wide', `${order.symbol} spread exceeds the profile limit`, {
          symbol: order.symbol,
          spreadBps,
          cap: profile.maxSpreadBps,
        });
      }
      const depth = order.side === 'buy' ? quote.askSize : quote.bidSize;
      if (depth < order.notional) {
        push('insufficient_liquidity', `not enough ${order.side} depth for ${order.symbol}`, {
          symbol: order.symbol,
          depth,
          requested: order.notional,
        });
      }
      const deviationBps = Math.floor((Math.abs(order.price - mid) * 10_000) / mid);
      if (deviationBps > profile.maxSlippageBps) {
        push('price_out_of_band', `${order.symbol} order price is outside the slippage band`, {
          symbol: order.symbol,
          deviationBps,
          cap: profile.maxSlippageBps,
        });
      }
    }
  }

  const available = mandate.budget.totalNotional - metrics.committedTotal - metrics.reservedNotional;
  if (totalNotional > available) {
    push('total_budget_exceeded', 'Proposal exceeds the unspent mandate budget', {
      requested: totalNotional,
      available: Math.max(available, 0),
    });
  }

  const dailyCap = Math.min(mandate.budget.dailyCap, profile.dailyCap);
  if (metrics.spentToday + totalNotional > dailyCap) {
    push('daily_cap_exceeded', 'Proposal exceeds the rolling 24h spend cap', {
      spentToday: metrics.spentToday,
      requested: totalNotional,
      cap: dailyCap,
    });
  }

  const weeklyCap = Math.min(mandate.budget.weeklyCap, profile.weeklyCap);
  if (metrics.spentWeek + totalNotional > weeklyCap) {
    push('weekly_cap_exceeded', 'Proposal exceeds the rolling 7d spend cap', {
      spentWeek: metrics.spentWeek,
      requested: totalNotional,
      cap: weeklyCap,
    });
  }

  const openSymbols = new Set(metrics.openPositions.filter((p) => p.qty > 0).map((p) => p.symbol));
  const newSymbols = new Set(validOrders.map((o) => o.symbol).filter((s) => !openSymbols.has(s)));
  if (openSymbols.size + newSymbols.size > mandate.budget.maxOpenPositions) {
    push('max_open_positions_exceeded', 'Proposal would exceed the open position limit', {
      open: openSymbols.size,
      adding: newSymbols.size,
      cap: mandate.budget.maxOpenPositions,
    });
  }

  const cashDelta = validOrders.reduce(
    (sum, order) => sum + (order.side === 'buy' ? order.notional : -order.notional),
    0,
  );

  if (account && Number.isSafeInteger(account.equity) && account.equity > 0) {
    const gross = metrics.positionsNotional + Math.max(cashDelta, 0);
    const leverageBps = Math.floor((gross * 10_000) / account.equity);
    if (leverageBps > profile.maxLeverageBps) {
      push('leverage_exceeded', 'Proposal exceeds the mandate leverage limit', {
        leverageBps,
        cap: profile.maxLeverageBps,
      });
    }

    const projected = new Map(
      metrics.openPositions.filter((p) => p.qty > 0).map((p) => [p.symbol, p.notional]),
    );
    for (const order of validOrders) {
      const current = projected.get(order.symbol) ?? 0;
      const next = order.side === 'buy' ? current + order.notional : Math.max(current - order.notional, 0);
      projected.set(order.symbol, next);
    }
    for (const [symbol, notional] of projected) {
      if (notional * 100 > profile.maxPositionPct * account.equity) {
        push('max_position_exceeded', `${symbol} would exceed the per-position limit`, {
          symbol,
          notional,
          equity: account.equity,
          maxPositionPct: profile.maxPositionPct,
        });
      }
    }
  }

  if (account && Number.isSafeInteger(account.cash) && account.cash >= 0) {
    if (account.cash - cashDelta < profile.minCashBuffer) {
      push('cash_buffer_breached', 'Proposal would breach the minimum cash buffer', {
        cash: account.cash,
        cashDelta,
        buffer: profile.minCashBuffer,
      });
    }
  }

  if (
    Number.isSafeInteger(metrics.globalExposureCap) &&
    metrics.globalExposureCap > 0 &&
    (metrics.globalExposure ?? 0) + Math.max(cashDelta, 0) > metrics.globalExposureCap
  ) {
    push('global_exposure_exceeded', 'Proposal exceeds the portfolio-wide exposure cap', {
      exposure: metrics.globalExposure ?? 0,
      requested: Math.max(cashDelta, 0),
      cap: metrics.globalExposureCap,
    });
  }

  if (Number.isSafeInteger(metrics.drawdownBps) && metrics.drawdownBps > profile.maxDrawdownBps) {
    push('drawdown_exceeded', 'Mandate drawdown limit already breached', {
      drawdownBps: metrics.drawdownBps,
      cap: profile.maxDrawdownBps,
    });
  }

  return { ok: violations.length === 0, violations, totals: { notional: totalNotional, sellNotional } };
}

export function estimateCost(orders, feeBps) {
  const notional = orders.reduce((sum, order) => sum + minor(order.notional, 'notional'), 0);
  return Math.ceil((notional * feeBps) / 10_000);
}
