"""Quant library bridge — optional, established libraries behind Eclipse tools.

This package is an *adapter layer*, not a second quant engine and not a second
orchestrator. The native `harness.quant` engine stays the source of truth for
fills, accounting, persisted experiments and strategy IR. The libraries here are
research instruments an agent may choose when they answer the question better:
QuantLib for derivatives, PyPortfolioOpt/Riskfolio/skfolio for allocation,
statsmodels/arch/hmmlearn/ruptures/PyWavelets for time-series statistics,
TA-Lib/pandas-ta for indicators, vectorbt/backtrader/bt/backtesting.py for
independent backtest cross-checks, quantstats/empyrical for performance, and
scikit-learn/XGBoost/LightGBM/CatBoost/Optuna/SHAP for ad-hoc modelling.

Rules that hold for every adapter:

* a missing wheel is an honest `LIBRARY_UNAVAILABLE` naming the install group —
  never a silently substituted model;
* every input is validated and coerced by `validation.py`, so the model never
  gets arbitrary Python execution through these tools;
* every output names the library (and version) that computed it, plus the
  assumptions and limitations that make the number interpretable;
* library results are research evidence, not an Eclipse-verified experiment —
  the deterministic engine remains the authority for persisted backtests.

Exports resolve lazily so importing the tool-name allowlist does not load the
adapter stack (numpy/pandas) at runtime boot.
"""

from __future__ import annotations

from typing import Any

from .tool_names import QUANTLIB_TOOLS

_EXPORTS: dict[str, tuple[str, str]] = {
    "CATALOG": (".catalog", "CATALOG"),
    "install_quantlib_layer": (".bootstrap", "install_quantlib_layer"),
    "inventory": (".catalog", "inventory"),
    "probe": (".catalog", "probe"),
    "register_quantlib_tools": (".tools", "register_quantlib_tools"),
}

__all__ = [
    "CATALOG",
    "QUANTLIB_TOOLS",
    "install_quantlib_layer",
    "inventory",
    "probe",
    "register_quantlib_tools",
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
