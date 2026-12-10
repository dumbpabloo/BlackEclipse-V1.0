"""End-to-end example: Eclipse's quant-library bridge on synthetic data.

Run from `Black-Eclipse-site/python`:

    python examples/quantlibs_workflow.py

It performs the same chain an agent turn would, without the LLM and without
network/market data:

  1. indicators (native or pandas-ta, whichever is available)
  2. a signals → independent backtest cross-check (vectorbt when installed)
  3. performance/risk metrics (quantstats + empyrical)
  4. portfolio optimisation across PyPortfolioOpt / Riskfolio / skfolio / native
  5. a GARCH volatility + HMM regime read on the return series

Every step names the library that answered and skips honestly when a wheel is
absent. The numeric output is deterministic (seeded synthetic bars); it is a
smoke example, not investment research.
"""

from __future__ import annotations

import numpy as np

from harness.quantlibs.adapters import backtest, performance, portfolio, technical, timeseries
from harness.quantlibs.catalog import inventory


def main() -> None:
    print("installed:", inventory()["summary"])

    rng = np.random.default_rng(42)
    n = 600
    close = 100.0 * np.exp(np.cumsum(rng.normal(0.0002, 0.01, n)))
    returns = np.diff(np.log(close))

    # 1. Indicators (the bridge prefers pandas-ta, then the native causal engine).
    ind = technical.compute({
        "close": close.tolist(),
        "high": (close * 1.004).tolist(),
        "low": (close * 0.996).tolist(),
        "indicators": [
            {"name": "ema", "params": {"period": 20}, "id": "fast"},
            {"name": "ema", "params": {"period": 50}, "id": "slow"},
            {"name": "atr", "params": {"period": 14}, "id": "atr"},
        ],
    })
    print(f"\n1. indicators via {ind['backend']}: {', '.join(ind['indicators'])}")
    fast = np.asarray([v if v is not None else np.nan
                       for v in ind["indicators"]["fast"]["series"]["value"]])
    slow = np.asarray([v if v is not None else np.nan
                       for v in ind["indicators"]["slow"]["series"]["value"]])
    entries = np.zeros(n)
    exits = np.zeros(n)
    for i in range(1, n):
        if np.isfinite(fast[i - 1:i + 1]).all() and np.isfinite(slow[i - 1:i + 1]).all():
            if fast[i] > slow[i] and fast[i - 1] <= slow[i - 1]:
                entries[i] = 1
            elif fast[i] < slow[i] and fast[i - 1] >= slow[i - 1]:
                exits[i] = 1

    # 2. Independent backtest cross-check.
    bt = backtest.run({"close": close.tolist(), "entries": entries.tolist(),
                       "exits": exits.tolist(), "engine": "auto",
                       "commission": 0.0005, "slippage": 0.0002})
    print(f"\n2. backtest via {bt['engine']}: total return "
          f"{bt['metrics']['totalReturn']:.2%}, max drawdown "
          f"{bt['metrics']['maxDrawdown']:.2%}, trades {bt['metrics']['trades']}")

    # 3. Performance/risk — two independent library definitions.
    perf = performance.analyse({"returns": returns.tolist(), "periodsPerYear": 252})
    for name in ("sharpe", "sortino", "maxDrawdown", "cagr"):
        qs = (perf.get("quantstats") or {}).get("metrics", {}).get(name)
        ep = (perf.get("empyrical") or {}).get("metrics", {}).get(name)
        print(f"\n3. {name}: quantstats={qs}, empyrical={ep}")

    # 4. Portfolio optimisation — compare library weights and the native engine.
    asset_returns = rng.normal(0.0004, 0.01, (n - 1, 5))
    opt = portfolio.optimise({
        "returns": asset_returns.tolist(), "assets": list("ABCDE"),
        "method": "max_sharpe", "backends": ["pypfopt", "riskfolio", "skfolio", "native"],
        "periodsPerYear": 252, "riskFreeRate": 0.02,
    })
    print(f"\n4. portfolio best-by-Sharpe: {opt['bestBySharpe']}")
    for row in opt["results"]:
        if "weights" in row:
            print(f"   {row['backend']}: {[round(w, 3) for w in row['weights']]}")

    # 5. Volatility/regime read.
    garch = timeseries.analyse({"operation": "garch", "values": returns.tolist(),
                                "p": 1, "q": 1, "horizon": 5})
    regimes = timeseries.analyse({"operation": "regimes", "values": returns.tolist(),
                                  "states": 2})
    print(f"\n5. GARCH persistence={garch['result']['persistence']:.3f}; "
          f"current HMM state={regimes['result']['currentState']} "
          f"(state means {regimes['result']['stateMeans']})")

    print("\nAll numbers above are computed research output, not investment advice.")


if __name__ == "__main__":
    main()
