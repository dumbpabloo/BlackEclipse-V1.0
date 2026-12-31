"""Canonical quant-library tool names (lightweight, no numpy/adapters)."""

from __future__ import annotations

QUANTLIB_TOOLS: tuple[str, ...] = (
    "ql_capabilities",
    "ql_indicators",
    "ql_timeseries",
    "ql_derivatives",
    "ql_portfolio",
    "ql_backtest",
    "ql_performance",
    "ql_optimize",
    "ql_factors",
    "ql_features",
    "ql_ml",
)

__all__ = ["QUANTLIB_TOOLS"]
