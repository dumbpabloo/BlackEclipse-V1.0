"""Agent tools for the quant-library bridge.

Eleven tools, one per research capability family. They share one contract:

* structured JSON in (validated by `validation.py`) and a structured envelope out;
* a text summary the model can read plus the full `data` payload;
* the library/version that computed each result, its assumptions, and — where a
  picture genuinely helps — a chart spec/figure computed from the same arrays.

Registration uses the existing `ToolRegistry`; no new orchestration, no arbitrary
Python execution, no second accounting engine.
"""

from __future__ import annotations

from typing import Any, Callable

from .errors import QuantLibraryError
from ..tools import ToolDefinition
from . import charts as chart_helpers
from .adapters import backtest as backtest_adapter
from .adapters import derivatives, factors, features, ml, optimization, performance
from .adapters import portfolio as portfolio_adapter
from .adapters import technical, timeseries
from .catalog import GROUPS, inventory

#: The stable agent-facing names. `agents.py` imports this tuple so the allowlist
#: cannot drift from what is registered.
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

_OUTPUT = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["OK", "ERROR"]},
        "operation": {"type": "string"},
        "library": {"type": "string"},
        "assumptions": {"type": "array", "items": {"type": "string"}},
        "warnings": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["status"],
}


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, QuantLibraryError):
        return (f"ERROR — {exc.code}: {exc.message}",
                {"status": "ERROR", "error": exc.to_dict()})
    return (f"ERROR — {type(exc).__name__}: {exc}",
            {"status": "ERROR", "error": {"code": "QL_FAILED", "message": str(exc)}})


def _ok(payload: dict[str, Any], text: str) -> tuple[str, Any]:
    data = {"status": "OK", **payload}
    return text, data


def _chart(payload: dict[str, Any], key: str, build: Callable[[], dict[str, Any]]) -> None:
    """Attach a chart, downgrading a render failure to a warning."""
    try:
        payload[key] = build()
    except Exception as exc:  # noqa: BLE001 - numbers stay available
        payload.setdefault("warnings", []).append(
            f"chart unavailable: {type(exc).__name__}: {exc}")


# ── capabilities ─────────────────────────────────────────────────────────────

async def ql_capabilities(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    group = args.get("group")
    if group is not None and str(group) not in GROUPS:
        return _err(ValueError(
            f"unknown group {group!r}; known groups: {', '.join(GROUPS)}"))
    result = inventory(group=str(group) if group else None,
                       installed_only=bool(args.get("installedOnly")))
    summary = result["summary"]
    lines = [
        f"Quant library bridge: {summary['installed']}/{summary['total']} libraries installed"
        + (f" in group {group!r}" if group else "") + ".",
        "Groups: " + ", ".join(f"{name} ({len(keys)})"
                               for name, keys in result["groups"].items()),
    ]
    missing = [row for row in result["libraries"] if not row["installed"]]
    if missing and not args.get("installedOnly"):
        lines.append("Missing (honest unavailability, not a fake fallback): "
                     + ", ".join(row["name"] for row in missing[:20])
                     + ("…" if len(missing) > 20 else ""))
    lines.append("Install a group with the matching python/requirements-quant*.txt, "
                 "or one library with its `install` command.")
    return _ok(result, "\n".join(lines))


# ── indicators ───────────────────────────────────────────────────────────────

async def ql_indicators(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = technical.compute(args)
        if args.get("chart"):
            close = args.get("close") or []
            series = [("close", close)]
            for label, item in list(result["indicators"].items())[:4]:
                for output, values in list(item["series"].items())[:1]:
                    series.append((f"{label}.{output}", values))
            window = 250
            trimmed = [(name, values[-window:]) for name, values in series]
            _chart(result, "chart", lambda: chart_helpers.line(
                ctx, title="Price and indicators", series=trimmed,
                x_label="bar (most recent 250)", y_label="value",
                source_tool="ql_indicators",
                note="Indicators computed on the supplied bars; warm-up values are null."))
        label_list = ", ".join(f"{k} ({v['backend']})" for k, v in result["indicators"].items())
        return _ok(result, f"Computed {len(result['indicators'])} indicator(s): {label_list}. "
                           f"Backend={result['backend']}, bars={result['bars']}.")
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── time series ──────────────────────────────────────────────────────────────

async def ql_timeseries(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = timeseries.analyse(args)
        operation = result["operation"]
        if args.get("chart"):
            values = [float(v) for v in args.get("values") or []]
            if operation == "arima":
                forecast = result["result"]["forecast"]
                hist = values[-150:]
                _chart(result, "chart", lambda: chart_helpers.line(
                    ctx, title="ARIMA forecast",
                    series=[("history", hist), ("forecast", forecast)],
                    x_label="observation", y_label="value", source_tool="ql_timeseries",
                    note="Model-based forecast; the in-sample fit is not out-of-sample evidence."))
            elif operation == "garch":
                vol = result["result"]["conditionalVolatility"]
                _chart(result, "chart", lambda: chart_helpers.line(
                    ctx, title="GARCH conditional volatility",
                    series=[("conditional volatility", vol)],
                    x_label="observation", y_label="volatility",
                    source_tool="ql_timeseries",
                    note="Conditional volatility, not direction."))
            else:
                _chart(result, "chart", lambda: chart_helpers.line(
                    ctx, title=f"{operation} input series",
                    series=[("series", values[-500:])],
                    x_label="observation", y_label="value", source_tool="ql_timeseries"))
        return _ok(result, f"{result['library']} — {operation} complete. "
                           + ("; ".join(result["assumptions"][:2])))
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── derivatives ──────────────────────────────────────────────────────────────

async def ql_derivatives(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = derivatives.run(args)
        text = f"{result['library']} — {result['operation']}."
        if "price" in result.get("result", {}):
            text += f" Price={result['result']['price']:.6g}"
            greeks = result["result"].get("greeks") or {}
            text += " Greeks: " + ", ".join(
                f"{k}={v:.4g}" for k, v in greeks.items() if v is not None)
        if "impliedVolatility" in result.get("result", {}):
            text += f" Implied vol={result['result']['impliedVolatility']:.6g}"
        return _ok(result, text)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── portfolio ────────────────────────────────────────────────────────────────

async def ql_portfolio(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = portfolio_adapter.optimise(args)
        if args.get("chart"):
            best = result["bestBySharpe"]
            row = next((item for item in result["results"]
                        if item.get("backend") == best and "weightsByAsset" in item), None)
            if row:
                _chart(result, "chart", lambda: chart_helpers.bar(
                    ctx, title=f"Portfolio weights ({best})",
                    labels=list(row["weightsByAsset"].keys()),
                    values=list(row["weightsByAsset"].values()),
                    x_label="asset", y_label="weight", source_tool="ql_portfolio",
                    note="Sample-estimated inputs; weights are not a recommendation."))
        usable = [row for row in result["results"] if "weights" in row]
        parts = []
        for row in usable:
            sharpe = row["metrics"].get("sharpe")
            parts.append(f"{row['backend']}: Sharpe="
                         f"{'n/a' if sharpe is None else f'{sharpe:.3f}'}, "
                         f"vol={row['metrics']['volatility']:.3f}")
        return _ok(result, f"{result['method']} across {len(usable)} backend(s). "
                           + "; ".join(parts) + ".")
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── backtest ─────────────────────────────────────────────────────────────────

async def ql_backtest(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = backtest_adapter.run(args)
        if args.get("chart"):
            equity = result["equityCurve"]
            _chart(result, "chart", lambda: chart_helpers.line(
                ctx, title=f"Equity curve ({result['engine']})",
                series=[("equity", equity)], x_label="bar", y_label="equity",
                source_tool="ql_backtest",
                note="Library-computed research result; not an Eclipse-verified experiment."))
        m = result["metrics"]
        sharpe = "n/a" if m["sharpe"] is None else f"{m['sharpe']:.2f}"
        return _ok(result, f"{result['engine']} — total return "
                           f"{m['totalReturn']:.2%}, max drawdown {m['maxDrawdown']:.2%}, "
                           f"Sharpe {sharpe}. "
                           "Library result, not a persisted Eclipse experiment.")
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── performance ──────────────────────────────────────────────────────────────

async def ql_performance(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = performance.analyse(args)
        if args.get("chart"):
            returns = [float(v) for v in args.get("returns") or []]
            equity = [1.0]
            for r in returns:
                equity.append(equity[-1] * (1.0 + r))
            _chart(result, "chart", lambda: chart_helpers.line(
                ctx, title="Cumulative return series", series=[("growth of 1", equity)],
                x_label="period", y_label="growth", source_tool="ql_performance",
                note="Computed from the supplied returns."))
            _chart(result, "distribution", lambda: chart_helpers.histogram(
                ctx, title="Return distribution", values=returns,
                source_tool="ql_performance"))
        qs = (result.get("quantstats") or {}).get("metrics") or {}
        ep = (result.get("empyrical") or {}).get("metrics") or {}
        def fmt(name: str) -> str:
            a, b = qs.get(name), ep.get(name)
            return (f"{name}: quantstats={a if a is None else round(a, 4)}, "
                    f"empyrical={b if b is None else round(b, 4)}")
        return _ok(result, "Performance metrics computed. " + "; ".join(
            fmt(n) for n in ("sharpe", "sortino", "maxDrawdown", "cagr")))
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── optimization ─────────────────────────────────────────────────────────────

async def ql_optimize(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = optimization.run(args)
        if args.get("chart") and result.get("operation") == "curve_fit":
            x = [float(v) for v in args.get("x") or []]
            y = [float(v) for v in args.get("y") or []]
            fitted = result["fitted"]
            _chart(result, "chart", lambda: chart_helpers.line(
                ctx, title=f"Curve fit: {result['model']}",
                series=[("observed", y), ("fitted", fitted)],
                x_label="x", y_label="y", source_tool="ql_optimize",
                note=f"In-sample fit (R²={result['r2']})."))
        op = result["operation"]
        text = f"{result['library']} — {op} complete."
        if op == "curve_fit":
            text += f" R²={result['r2']}, RMSE={result['rmse']:.6g}."
        elif op == "constrained_min_variance":
            text += f" weights={[round(w, 4) for w in result['weights']]}."
        elif op == "optuna_tune":
            text += f" best CV={result['bestCvScore']:.6g}, holdout={result['holdoutScore']:.6g}."
        return _ok(result, text)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── factors ──────────────────────────────────────────────────────────────────

async def ql_factors(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = factors.run(args)
        if args.get("chart"):
            ic = result["informationCoefficient"]
            labels = list(ic.keys())
            values = [ic[k]["mean"] for k in labels]
            _chart(result, "chart", lambda: chart_helpers.bar(
                ctx, title="Factor information coefficient by horizon",
                labels=[f"{label} period(s)" for label in labels], values=values,
                x_label="forward period", y_label="mean IC", source_tool="ql_factors",
                note="Sample IC; not a trading edge."))
        ic = result["informationCoefficient"]
        text = "; ".join(f"{k}-period IC={v['mean']:.4f} (n={v['observations']})"
                         for k, v in ic.items())
        return _ok(result, f"Alphalens factor analysis: {text}.")
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── features ─────────────────────────────────────────────────────────────────

async def ql_features(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = features.run(args)
        if args.get("chart"):
            op = result["operation"]
            if op == "forecast":
                _chart(result, "chart", lambda: chart_helpers.line(
                    ctx, title=f"sktime forecast ({result['method']})",
                    series=[("history tail", result["historyTail"]),
                            ("forecast", result["forecast"])],
                    x_label="period", y_label="value", source_tool="ql_features",
                    note="Point forecast only; no interval is claimed."))
            elif op == "anomaly":
                scores = result["scores"]
                _chart(result, "chart", lambda: chart_helpers.line(
                    ctx, title=f"Anomaly scores ({result['model']})",
                    series=[("score", scores)], x_label="row", y_label="score",
                    source_tool="ql_features"))
        if result["operation"] == "extract":
            text = f"Extracted {result['featureCount']} time-series features ({result['profile']})."
        elif result["operation"] == "forecast":
            text = (f"{result['method']} forecast over {result['horizon']} periods: "
                    f"{[round(v, 6) for v in result['forecast'][:5]]}…")
        else:
            text = (f"{result['model']} flagged {result['anomalyCount']} of "
                    f"{result['rows']} rows at contamination={result['contamination']}.")
        return _ok(result, text)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── ad-hoc ML ────────────────────────────────────────────────────────────────

async def ql_ml(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = ml.run(args)
        if args.get("chart") and result.get("featureImportance"):
            importance = result["featureImportance"]
            labels = list(importance.keys())[:20]
            _chart(result, "chart", lambda: chart_helpers.bar(
                ctx, title=f"Feature importance ({result['family']})",
                labels=labels, values=[importance[k] for k in labels],
                x_label="feature", y_label="importance", source_tool="ql_ml",
                note="In-sample model attribution, not causality."))
        metrics = ", ".join(f"{k}={v:.4g}" for k, v in result["metrics"].items()
                            if v is not None)
        return _ok(result, f"{result['family']} {result['task']} fit on a chronological "
                           f"split ({result['split']['trainRows']} train / "
                           f"{result['split']['testRows']} test): {metrics}.")
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


# ── registration ─────────────────────────────────────────────────────────────

_INDICATOR_SCHEMA = {"type": "object", "properties": {
    "close": {"type": "array", "items": {"type": "number"}},
    "open": {"type": "array", "items": {"type": "number"}},
    "high": {"type": "array", "items": {"type": "number"}},
    "low": {"type": "array", "items": {"type": "number"}},
    "volume": {"type": "array", "items": {"type": "number"}},
    "indicators": {"type": "array", "items": {"type": "object"}, "description":
                   "Each item: {name, params?, id?, source?}. Names: "
                   + ", ".join(sorted(technical.INDICATORS))},
    "backend": {"type": "string", "enum": ["auto", "talib", "pandas_ta", "native"]},
    "chart": {"type": "boolean", "description": "Also render a computed chart."},
}, "required": ["close", "indicators"]}


def register_quantlib_tools(registry: Any) -> list[str]:
    def _def(name: str, description: str, handler: Any, schema: dict[str, Any],
             timeout: int = 120_000, tags: tuple[str, ...] = (),
             long_running: bool = False) -> None:
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema, handler=handler,
            permission="read", risk="low", timeout_ms=timeout,
            output_schema=_OUTPUT, tags=tags, domain="quant",
            long_running=long_running,
        ))

    _def("ql_capabilities",
         "Report which optional quantitative libraries are actually installed, their "
         "versions, licenses, dependency groups and limitations. Use this before "
         "claiming a library-based result is available; a missing wheel is reported "
         "with its install command, never hidden.",
         ql_capabilities, {"type": "object", "properties": {
             "group": {"type": "string", "enum": sorted(GROUPS)},
             "installedOnly": {"type": "boolean"}}},
         tags=("quant", "libraries", "capabilities", "dependencies"))

    _def("ql_indicators",
         "Compute technical indicators with TA-Lib, pandas-ta-classic or the native "
         "causal engine (auto-selected; duplicates computed once). Supports SMA, EMA, "
         "WMA, RSI, MACD, Bollinger, ATR, ADX, stochastic, OBV, MFI, CCI, Williams %R "
         "and ROC. The native engine remains authoritative for backtests.",
         ql_indicators, _INDICATOR_SCHEMA,
         tags=("quant", "indicator", "ta-lib", "rsi", "macd", "technical analysis"))

    _def("ql_timeseries",
         "Time-series statistics through statsmodels/arch/hmmlearn/ruptures/PyWavelets: "
         "stationarity (ADF+KPSS), ARIMA forecasts, GARCH volatility, HMM regimes, "
         "change points, wavelet decomposition and cointegration. Choose the operation "
         "the question needs; each result reports its model order and assumptions.",
         ql_timeseries, {"type": "object", "properties": {
             "operation": {"type": "string", "enum": [
                 "stationarity", "arima", "garch", "regimes", "change_points",
                 "wavelet", "cointegration"]},
             "values": {"type": "array", "items": {"type": "number"}},
             "secondary": {"type": "array", "items": {"type": "number"},
                           "description": "Second series for cointegration."},
             "p": {"type": "integer"}, "d": {"type": "integer"}, "q": {"type": "integer"},
             "horizon": {"type": "integer"}, "states": {"type": "integer"},
             "covariance": {"type": "string"},
             "model": {"type": "string", "enum": ["l2", "rbf", "linear"]},
             "penalty": {"type": "number"}, "minSize": {"type": "integer"},
             "level": {"type": "integer"}, "wavelet": {"type": "string"},
             "seed": {"type": "integer"}, "randomSeed": {"type": "integer"},
             "iterations": {"type": "integer"},
             "chart": {"type": "boolean"}}, "required": ["operation", "values"]},
         tags=("quant", "statistics", "garch", "arima", "regime", "stationarity",
               "change point", "wavelet", "cointegration"))

    _def("ql_derivatives",
         "Price European/American options, compute Greeks, solve implied volatility and "
         "build zero curves with QuantLib. Market conventions (day count, rate, "
         "dividend yield) are explicit and echoed in the result.",
         ql_derivatives, {"type": "object", "properties": {
             "operation": {"type": "string", "enum": [
                 "price", "implied_volatility", "yield_curve"]},
             "style": {"type": "string", "enum": ["european", "american"]},
             "optionType": {"type": "string", "enum": ["call", "put"]},
             "spot": {"type": "number"}, "strike": {"type": "number"},
             "riskFreeRate": {"type": "number"}, "dividendYield": {"type": "number"},
             "volatility": {"type": "number"}, "maturityYears": {"type": "number"},
             "marketPrice": {"type": "number"}, "steps": {"type": "integer"},
             "dayCount": {"type": "string",
                          "enum": ["actual365fixed", "actual360", "thirty360"]},
             "tenors": {"type": "array", "items": {"type": "number"}},
             "rates": {"type": "array", "items": {"type": "number"}}},
             "required": ["operation"]},
         tags=("quant", "options", "derivatives", "quantlib", "greeks", "volatility"))

    _def("ql_portfolio",
         "Optimise a portfolio with PyPortfolioOpt, Riskfolio-Lib and/or skfolio using a "
         "supplied T×N returns matrix, and compare each backend with Eclipse's native "
         "optimiser. Methods: min volatility, max Sharpe, risk parity, HRP, efficient "
         "return/risk, CVaR. Expected returns/covariance are estimated once and shared.",
         ql_portfolio, {"type": "object", "properties": {
             "returns": {"type": "array", "items": {"type": "array",
                                                    "items": {"type": "number"}}},
             "assets": {"type": "array", "items": {"type": "string"}},
             "method": {"type": "string", "enum": [
                 "min_volatility", "max_sharpe", "risk_parity", "hrp",
                 "efficient_return", "efficient_risk", "cvar"]},
             "backends": {"type": "array", "items": {"type": "string"}},
             "periodsPerYear": {"type": "integer"},
             "riskFreeRate": {"type": "number"},
             "minWeight": {"type": "number"}, "maxWeight": {"type": "number"},
             "targetReturn": {"type": "number"},
             "targetVolatility": {"type": "number"},
             "chart": {"type": "boolean"}}, "required": ["returns"]},
         tags=("quant", "portfolio", "optimisation", "mean variance", "risk parity",
               "hrp", "cvar"))

    _def("ql_backtest",
         "Run a long-only signal backtest through an independent engine (vectorbt, "
         "backtesting.py, bt, Backtrader, or a transparent native approximation). "
         "Cross-checks the deterministic Eclipse engine; results are labelled research "
         "evidence, never persisted Eclipse experiments.",
         ql_backtest, {"type": "object", "properties": {
             "close": {"type": "array", "items": {"type": "number"}},
             "high": {"type": "array", "items": {"type": "number"}},
             "low": {"type": "array", "items": {"type": "number"}},
             "open": {"type": "array", "items": {"type": "number"}},
             "volume": {"type": "array", "items": {"type": "number"}},
             "entries": {"type": "array", "items": {"type": "number"}},
             "exits": {"type": "array", "items": {"type": "number"}},
             "engine": {"type": "string", "enum": [
                 "auto", "vectorbt", "backtesting", "bt", "backtrader", "native"]},
             "commission": {"type": "number"}, "slippage": {"type": "number"},
             "initialCash": {"type": "number"}, "periodsPerYear": {"type": "integer"},
             "chart": {"type": "boolean"}},
             "required": ["close", "entries", "exits"]},
         tags=("quant", "backtest", "vectorbt", "backtrader", "signal", "simulation"),
         long_running=True)

    _def("ql_performance",
         "Compute performance and risk statistics with QuantStats and Empyrical "
         "(Sharpe, Sortino, Calmar, drawdown, CAGR, volatility, VaR/CVaR, tail ratio, "
         "win rate, profit factor), showing where the two libraries disagree.",
         ql_performance, {"type": "object", "properties": {
             "returns": {"type": "array", "items": {"type": "number"}},
             "benchmark": {"type": "array", "items": {"type": "number"}},
             "periodsPerYear": {"type": "integer"},
             "riskFreeRate": {"type": "number"},
             "chart": {"type": "boolean"}}, "required": ["returns"]},
         tags=("quant", "performance", "risk", "sharpe", "sortino", "drawdown",
               "quantstats"))

    _def("ql_optimize",
         "Structured mathematical optimisation: SciPy curve fitting (named models), "
         "constrained mean-variance via SciPy SLSQP or CVXPY, Optuna chronological "
         "hyperparameter search, and safe SymPy polynomial operations. No arbitrary "
         "expression evaluation.",
         ql_optimize, {"type": "object", "properties": {
             "operation": {"type": "string", "enum": [
                 "curve_fit", "constrained", "optuna_tune", "polynomial"]},
             "x": {"type": "array", "items": {"type": "number"}},
             "y": {"type": "array", "items": {"type": "number"}},
             "model": {"type": "string", "enum": [
                 "exponential", "power", "logistic", "polynomial2", "polynomial3"]},
             "initialParams": {"type": "array", "items": {"type": "number"}},
             "returns": {"type": "array", "items": {"type": "array",
                                                    "items": {"type": "number"}}},
             "backend": {"type": "string", "enum": ["scipy", "cvxpy"]},
             "targetReturn": {"type": "number"}, "minWeight": {"type": "number"},
             "maxWeight": {"type": "number"}, "periodsPerYear": {"type": "integer"},
             "riskFreeRate": {"type": "number"},
             "features": {"type": "array", "items": {"type": "array",
                                                     "items": {"type": "number"}}},
             "target": {"type": "array", "items": {"type": "number"}},
             "task": {"type": "string", "enum": ["regression", "classification"]},
             "family": {"type": "string", "enum": ["ridge", "random_forest",
                                                   "gradient_boosting"]},
             "trials": {"type": "integer"}, "folds": {"type": "integer"},
             "coefficients": {"type": "array", "items": {"type": "number"}},
             "polyOperation": {"type": "string", "enum": ["roots", "derivative",
                                                          "integral", "evaluate"]},
             "at": {"type": "number"}, "chart": {"type": "boolean"}},
             "required": ["operation"]},
         tags=("quant", "optimisation", "scipy", "cvxpy", "optuna", "sympy", "tuning"),
         long_running=True)

    _def("ql_factors",
         "Factor research through Alphalens-Reloaded: information coefficient, quantile "
         "returns, factor returns and rank autocorrelation from a price panel and a "
         "point-in-time factor panel. Cross-check to the native Factor Lab.",
         ql_factors, {"type": "object", "properties": {
             "prices": {"type": "array", "items": {"type": "array",
                                                   "items": {"type": "number"}}},
             "factor": {"type": "array", "items": {"type": "array",
                                                   "items": {"type": "number"}}},
             "assets": {"type": "array", "items": {"type": "string"}},
             "periods": {"type": "array", "items": {"type": "integer"}},
             "quantiles": {"type": "integer"}, "chart": {"type": "boolean"}},
             "required": ["prices", "factor"]},
         tags=("quant", "factor", "alphalens", "information coefficient", "alpha"))

    _def("ql_features",
         "Time-series feature extraction (tsfresh), forecasting (sktime) and anomaly "
         "detection (PyOD). Use when a wide feature set, an established forecaster or an "
         "unsupervised outlier check helps; each operation reports its parameters.",
         ql_features, {"type": "object", "properties": {
             "operation": {"type": "string", "enum": ["extract", "forecast", "anomaly"]},
             "values": {"type": "array", "items": {"type": "number"}},
             "profile": {"type": "string", "enum": ["minimal", "efficient"]},
             "method": {"type": "string", "enum": ["naive", "seasonal_naive", "ets",
                                                   "theta"]},
             "horizon": {"type": "integer"}, "season": {"type": "integer"},
             "features": {"type": "array", "items": {"type": "array",
                                                     "items": {"type": "number"}}},
             "model": {"type": "string", "enum": ["iforest", "lof", "knn", "hbos",
                                                  "ecod"]},
             "contamination": {"type": "number"}, "lags": {"type": "integer"},
             "chart": {"type": "boolean"}}, "required": ["operation"]},
         tags=("quant", "features", "tsfresh", "sktime", "forecast", "anomaly", "pyod"))

    _def("ql_ml",
         "Ad-hoc supervised modelling with scikit-learn/XGBoost/LightGBM/CatBoost on a "
         "supplied feature matrix and target: one chronological train/test evaluation, "
         "metrics, feature importance and optional SHAP attribution. Durable experiments "
         "belong to the ML Research Lab.",
         ql_ml, {"type": "object", "properties": {
             "operation": {"type": "string", "enum": ["fit"]},
             "features": {"type": "array", "items": {"type": "array",
                                                     "items": {"type": "number"}}},
             "target": {"type": "array", "items": {"type": "number"}},
             "featureNames": {"type": "array", "items": {"type": "string"}},
             "task": {"type": "string", "enum": ["regression", "classification"]},
             "family": {"type": "string", "enum": [
                 "ridge", "logistic", "random_forest", "extra_trees", "xgboost",
                 "lightgbm", "catboost"]},
             "hyperparameters": {"type": "object"},
             "testFraction": {"type": "number"}, "randomSeed": {"type": "integer"},
             "explain": {"type": "boolean"}, "chart": {"type": "boolean"}},
             "required": ["features", "target"]},
         tags=("quant", "machine learning", "sklearn", "xgboost", "lightgbm",
               "catboost", "shap"))

    return list(QUANTLIB_TOOLS)


__all__ = ["QUANTLIB_TOOLS", "register_quantlib_tools"]
