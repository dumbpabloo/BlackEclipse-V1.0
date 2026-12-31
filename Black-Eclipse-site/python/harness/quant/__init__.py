"""BlackEclipse Quant Engine — deterministic trading, backtesting and research.

The engine is the source of truth for trading calculations (P&L, fills, sizing,
drawdown, Sharpe, ...). The LLM orchestrates: it authors and edits *strategy
specifications* and calls tools; it never computes a metric itself.

Modules:
  * `strategy`     — the structured strategy contract + validation + versioning
  * `data`         — market-data adapter, point-in-time dataset, quality checks
  * `indicators`   — causal technical indicators
  * `rules`        — the rule DSL evaluator
  * `orders`       — order lifecycle + state machine
  * `execution`    — commission / slippage / spread / impact simulation
  * `sizing`       — position sizing methods
  * `risk`         — pre-trade risk limits
  * `portfolio`    — cash / positions / P&L / exposure
  * `metrics`      — performance, risk and trade statistics
  * `engine`       — the event-driven backtest loop + result envelope
  * `store`        — experiment/strategy persistence (agent-memory.db) + artifacts
  * `tools`        — agent tools
  * `routers`      — FastAPI surface

Package-level exports are loaded lazily. Importing `harness.quant.strategy`
(which the agent/tool import graph needs at boot) must not pull in the
backtest engine, numpy or pandas until a caller actually uses them.
"""

from __future__ import annotations

from typing import Any

_EXPORTS: dict[str, tuple[str, str]] = {
    "ENGINE_VERSION": (".engine", "ENGINE_VERSION"),
    "BacktestConfig": (".engine", "BacktestConfig"),
    "BacktestEngine": (".engine", "BacktestEngine"),
    "BacktestResult": (".engine", "BacktestResult"),
    "run_backtest": (".engine", "run_backtest"),
    "run_portfolio_backtest": (".engine", "run_portfolio_backtest"),
    "StrategySpec": (".strategy", "StrategySpec"),
    "bump_version": (".strategy", "bump_version"),
    "parse_strategy": (".strategy", "parse_strategy"),
    "validate_strategy": (".strategy", "validate_strategy"),
}

__all__ = [
    "ENGINE_VERSION",
    "BacktestConfig",
    "BacktestEngine",
    "BacktestResult",
    "StrategySpec",
    "bump_version",
    "parse_strategy",
    "run_backtest",
    "run_portfolio_backtest",
    "validate_strategy",
]


def __getattr__(name: str) -> Any:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    import importlib  # noqa: PLC0415

    module_name, attribute = target
    module = importlib.import_module(module_name, __name__)
    value = getattr(module, attribute)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted({*globals(), *__all__})
