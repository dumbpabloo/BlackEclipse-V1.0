#!/usr/bin/env python3
"""Verify the strategy-finder pipeline's invariants from a clean checkout.

This is the cheap, deterministic guard (no network, no database):

  * the shipped instrument registry still contains the liquid US tickers;
  * the documented StrategySpec example parses and validates verbatim;
  * the legacy flat entry/exit shape normalises to `rules.entry.long`;
  * float commission/slippage are accepted as fixed-cost shorthand;
  * a stale series is refused with `DATA_STALE`;
  * a synthetic SMA strategy runs end to end and produces an equity curve.

The live provider path is covered by the same assertions in CI through
`python/tests/test_quant_pipeline_regressions.py` plus the bridge tests.
Exit code 0 = all invariants hold.
"""

from __future__ import annotations

import asyncio
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from harness.market.models import HistoricalPriceSeries, MarketMeta, OHLCVBar  # noqa: E402
from harness.quant import fixtures as F  # noqa: E402
from harness.quant import strategy as S  # noqa: E402
from harness.quant.datasets import fetch_series, resolve_dataset  # noqa: E402
from harness.quant.engine import BacktestConfig, run_backtest  # noqa: E402
from harness.quant.errors import StaleData  # noqa: E402
from harness.quant.strategy_schema import MINIMAL_STRATEGY_EXAMPLE  # noqa: E402

REQUIRED_SYMBOLS = ("SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META")


class FixtureGateway:
    def __init__(self, rows, provider: str = "synthetic"):
        self.rows = rows
        self.provider = provider

    async def get_historical_prices(self, symbol, market=None, **kwargs):
        bars = [
            row if isinstance(row, OHLCVBar) else OHLCVBar(**row)
            for row in self.rows
        ]
        return HistoricalPriceSeries(
            meta=MarketMeta(symbol=symbol, provider=self.provider, asset_type="equity"),
            interval=kwargs.get("interval") or "1d",
            bars=bars,
        )


def check_registry() -> None:
    text = (ROOT / "src" / "lib" / "scraper" / "markets.ts").read_text(encoding="utf-8")
    missing = [s for s in REQUIRED_SYMBOLS if not re.search(rf'symbol:\s*"{re.escape(s)}"', text)]
    if missing:
        raise SystemExit(f"FAIL registry: missing {', '.join(missing)}")
    print(f"OK  registry: {len(REQUIRED_SYMBOLS)} liquid US instruments present")


def check_schema() -> None:
    spec = S.parse_strategy(MINIMAL_STRATEGY_EXAMPLE)
    errors = S.errors_only(S.validate_strategy(spec))
    if errors:
        raise SystemExit(f"FAIL schema: {[e.to_dict() for e in errors]}")
    print("OK  schema: documented minimal spec validates verbatim")


def check_flat_shorthand() -> None:
    spec = S.parse_strategy({
        "id": "flat", "name": "Flat", "universe": {"symbols": ["SPY"]},
        "indicators": [{"id": "f", "type": "sma", "params": {"period": 50}}],
        "rules": {
            "entry": {"indicator": "f", "comparison": "gt", "value": 0},
            "exit": {"indicator": "f", "comparison": "lt", "value": 0},
        },
    })
    assert spec.rules.entry.long is not None
    print("OK  rules: flat entry/exit normalised to rules.entry.long")


def check_costs() -> None:
    spec = S.parse_strategy({
        "id": "cost", "name": "Cost", "universe": {"symbols": ["SPY"]},
        "execution": {"commission": 0.0005, "slippage": 0.0005},
    })
    assert spec.execution.commission.type == "fixed"
    assert spec.execution.slippage.type == "fixed"
    print("OK  costs: float shorthand coerced to fixed models")


def check_staleness() -> None:
    stale_rows = [
        OHLCVBar(timestamp=f"2023-01-{i:02d}T00:00:00", open=100, high=101, low=99, close=100, volume=1)
        for i in range(2, 30)
    ]
    try:
        asyncio.run(fetch_series(
            FixtureGateway(stale_rows, provider="yfinance"),
            "SPY", interval="1d", end="2026-12-01",
        ))
    except StaleData as exc:
        print(f"OK  staleness: {exc.code} — {exc.message.splitlines()[0][:90]}…")
        return
    raise SystemExit("FAIL staleness: a 2023 series was accepted for a 2026 window")


def check_end_to_end() -> None:
    rows = F.bull_market("SPY", n=300, start_time=datetime.now(timezone.utc) - timedelta(days=300))
    gateway = FixtureGateway(rows)
    spec = S.parse_strategy({
        "id": "sma50", "name": "SMA 50 trend",
        "universe": {"symbols": ["SPY"]},
        "timeframes": {"primary": "1d"},
        "indicators": [
            {"id": "fast", "type": "ema", "params": {"period": 5}},
            {"id": "slow", "type": "ema", "params": {"period": 20}},
        ],
        "rules": {
            "entry": {"long": {"conditions": [
                {"left": {"ref": "fast"}, "op": "cross_above", "right": {"ref": "slow"}}]}},
            "exit": {"long": {"conditions": [
                {"left": {"ref": "fast"}, "op": "cross_below", "right": {"ref": "slow"}}]}},
        },
        "position_sizing": {"type": "percent_equity", "value": 90},
        "execution": {"commission": 0.0005, "slippage": 0.0005},
    })
    dataset = asyncio.run(resolve_dataset(gateway, ["SPY"], primary="1d"))
    result = run_backtest(spec, dataset, BacktestConfig(initial_capital=100_000))
    if result.status != "OK" or not result.equity_curve:
        raise SystemExit(f"FAIL backtest: status={result.status} errors={result.errors[:2]}")
    head = result.equity_curve[:2]
    tail = result.equity_curve[-2:]
    print(f"OK  backtest: {len(result.equity_curve)} equity points, "
          f"{len(result.trades)} trades, final={result.equity_curve[-1].get('equity')}")
    print(f"    equity head: {head}")
    print(f"    equity tail: {tail}")


def main() -> int:
    check_registry()
    check_schema()
    check_flat_shorthand()
    check_costs()
    check_staleness()
    check_end_to_end()
    print("\nPASS — strategy-finder pipeline invariants hold")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
