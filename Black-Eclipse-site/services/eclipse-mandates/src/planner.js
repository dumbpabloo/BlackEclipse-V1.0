export function createMomentumPlanner({ lookback = 20, thresholdBps = 100, tradeFractionBps = 2500 } = {}) {
  const points = Math.max(2, Number(lookback) || 20);
  return async function momentumPlanner(mandate, { service }) {
    const symbol = mandate.assetAllowlist[0];
    if (!symbol) return null;
    const history = service.getPriceHistory(symbol, points);
    if (history.length < points) return null;
    const total = history.reduce((sum, point) => sum + point.price, 0);
    const sma = Math.floor(total / history.length);
    if (sma <= 0) return null;
    const last = history[history.length - 1].price;
    const threshold = Math.floor((sma * thresholdBps) / 10_000);
    const position = service.listPositions(mandate.id).find((item) => item.symbol === symbol && item.qty > 0);
    const notional = Math.max(
      1,
      Math.min(
        mandate.budget.perTradeCap,
        Math.floor((mandate.budget.totalNotional * tradeFractionBps) / 10_000),
      ),
    );

    if (!position && last >= sma + threshold) {
      if (notional < last) return null;
      return {
        orders: [{ symbol, side: 'buy', notional, price: last }],
        rationale: `momentum ${symbol}: last ${last} at or above SMA(${points}) ${sma}`,
      };
    }
    if (position && last <= sma - threshold) {
      const price = position.markPrice > 0 ? position.markPrice : last;
      return {
        orders: [{ symbol, side: 'sell', notional: position.qty * price, price }],
        rationale: `momentum exit ${symbol}: last ${last} at or below SMA(${points}) ${sma}`,
      };
    }
    return null;
  };
}

export function createPlanner(name, options = {}) {
  if (name === 'momentum') return createMomentumPlanner(options);
  if (name === 'none' || !name) return null;
  throw new Error(`unknown planner ${name}`);
}
