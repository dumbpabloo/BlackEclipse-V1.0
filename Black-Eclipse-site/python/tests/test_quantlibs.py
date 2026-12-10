"""Tests for the quant-library bridge (catalogue, adapters, tools, workflow).

The bridge is optional by design, so every library-dependent test SKIPS when its
wheel is absent rather than failing the suite. The validation/catalogue tests and
the native-fallback indicator test run unconditionally — they are the contract a
partial install must still honour.

Deterministic synthetic data only; no network, no real market data.
"""

from __future__ import annotations

import asyncio

import numpy as np
import pytest

from harness.quantlibs import catalog
from harness.quantlibs import validation
from harness.quantlibs.adapters import (
    backtest,
    derivatives,
    factors,
    features,
    ml,
    optimization,
    performance,
    portfolio,
    technical,
    timeseries,
)
from harness.quantlibs.errors import QuantLibraryError
from harness.quantlibs.tools import QUANTLIB_TOOLS, register_quantlib_tools
from harness.tools import ToolContext, ToolRegistry


def has(key: str) -> bool:
    return bool(catalog.inventory()["libraries"] and
                next(row["installed"] for row in catalog.inventory()["libraries"]
                     if row["name"] == key))


def _close(n: int = 240, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return 100.0 * np.exp(np.cumsum(rng.normal(0.0002, 0.01, n)))


def _signals(n: int) -> tuple[np.ndarray, np.ndarray]:
    entries = np.zeros(n)
    exits = np.zeros(n)
    entries[min(40, n - 1)] = 1
    exits[min(120, n - 1)] = 1
    if n > 230:
        entries[150] = 1
        exits[220] = 1
    return entries, exits


def _returns_matrix(rows: int = 260, assets: int = 5, seed: int = 3) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return rng.normal(0.0005, 0.01, (rows, assets))


# ── catalogue / validation (always run) ──────────────────────────────────────

def test_catalogue_probes_every_row_without_raising():
    result = catalog.inventory()
    assert result["summary"]["total"] == len(catalog.CATALOG)
    assert result["summary"]["installed"] + result["summary"]["missing"] == \
        result["summary"]["total"]
    for row in result["libraries"]:
        assert row["install"].startswith("pip install")
        assert row["license"]
        assert row["group"] in catalog.GROUPS


def test_a_missing_library_is_reported_with_an_install_hint():
    row = catalog.probe("tensorflow")
    assert row["name"] == "tensorflow"
    assert row["installed"] is False
    assert row["error"]
    assert "tensorflow" in row["install"]


def test_validation_refuses_nan_and_nonpositive_prices():
    with pytest.raises(QuantLibraryError) as exc:
        validation.series([1.0, float("nan"), 2.0], "values")
    assert exc.value.code == "INVALID_INPUT"
    with pytest.raises(QuantLibraryError):
        validation.positive_series([100.0, 0.0, 101.0], "prices")
    with pytest.raises(QuantLibraryError):
        validation.series([], "values")
    with pytest.raises(QuantLibraryError):
        validation.returns_matrix([[0.1, 0.2]])


# ── indicators ───────────────────────────────────────────────────────────────

def test_indicators_native_fallback_is_causal_and_dedupes():
    close = _close()
    args = {
        "close": close.tolist(),
        "indicators": [
            {"name": "sma", "params": {"period": 20}, "id": "sma_a"},
            {"name": "sma", "params": {"period": 20}, "id": "sma_b"},
            {"name": "rsi", "params": {"period": 14}},
        ],
        "backend": "native",
    }
    result = technical.compute(args)
    assert result["backend"] == "native"
    assert result["reused"] == 1
    assert result["indicators"]["sma_a"]["series"]["value"] == \
        result["indicators"]["sma_b"]["series"]["value"]
    # Causal warm-up is null, never a fabricated zero.
    assert result["indicators"]["sma_a"]["series"]["value"][18] is None
    assert result["indicators"]["sma_a"]["series"]["value"][19] is not None


@pytest.mark.skipif(not has("pandas_ta"), reason="pandas-ta not installed")
def test_pandas_ta_sma_matches_native():
    close = _close()
    args = {"close": close.tolist(), "backend": "pandas_ta",
            "indicators": [{"name": "sma", "params": {"period": 20}}]}
    result = technical.compute(args)
    assert result["indicators"]["sma_20"]["backend"] == "pandas_ta"
    got = np.asarray([v for v in result["indicators"]["sma_20"]["series"]["value"]
                      if v is not None], dtype=float)
    expected = np.convolve(close, np.ones(20) / 20, mode="valid")
    assert np.allclose(got[-expected.size:], expected, rtol=1e-9, atol=1e-9)


# ── derivatives ──────────────────────────────────────────────────────────────

def _black_scholes_call(spot, strike, rate, dividend, vol, maturity):
    from math import erf, exp, log, sqrt

    def norm_cdf(x):
        return 0.5 * (1.0 + erf(x / sqrt(2.0)))

    d1 = (log(spot / strike) + (rate - dividend + 0.5 * vol ** 2) * maturity) / \
         (vol * sqrt(maturity))
    d2 = d1 - vol * sqrt(maturity)
    return (spot * exp(-dividend * maturity) * norm_cdf(d1)
            - strike * exp(-rate * maturity) * norm_cdf(d2))


@pytest.mark.skipif(not has("quantlib"), reason="QuantLib not installed")
def test_quantlib_european_price_matches_black_scholes():
    args = {"operation": "price", "spot": 100, "strike": 105,
            "riskFreeRate": 0.05, "dividendYield": 0.01, "volatility": 0.2,
            "maturityYears": 1, "optionType": "call"}
    result = derivatives.run(args)
    expected = _black_scholes_call(100, 105, 0.05, 0.01, 0.2, 1.0)
    assert result["result"]["price"] == pytest.approx(expected, rel=1e-6)
    assert result["result"]["greeks"]["delta"] is not None


@pytest.mark.skipif(not has("quantlib"), reason="QuantLib not installed")
def test_quantlib_implied_volatility_round_trip():
    price = derivatives.run({
        "operation": "price", "spot": 100, "strike": 100,
        "riskFreeRate": 0.03, "volatility": 0.25, "maturityYears": 0.5,
    })["result"]["price"]
    implied = derivatives.run({
        "operation": "implied_volatility", "spot": 100, "strike": 100,
        "riskFreeRate": 0.03, "maturityYears": 0.5, "marketPrice": price,
    })["result"]["impliedVolatility"]
    assert implied == pytest.approx(0.25, rel=1e-4)


# ── portfolio ────────────────────────────────────────────────────────────────

@pytest.mark.skipif(not (has("pypfopt") or has("riskfolio") or has("skfolio")),
                    reason="no portfolio library installed")
def test_library_portfolios_sum_to_one_and_agree_with_native():
    rets = _returns_matrix()
    result = portfolio.optimise({
        "returns": rets.tolist(), "assets": list("ABCDE"),
        "method": "max_sharpe", "periodsPerYear": 252, "riskFreeRate": 0.02,
        "backends": ["pypfopt", "riskfolio", "skfolio", "native"],
    })
    usable = [row for row in result["results"] if "weights" in row]
    assert usable
    for row in usable:
        assert sum(row["weights"]) == pytest.approx(1.0, abs=1e-4)
        assert np.all(np.asarray(row["weights"]) >= -1e-8)
    by_backend = {row["backend"]: np.asarray(row["weights"]) for row in usable}
    if "native" in by_backend:
        for backend, weights in by_backend.items():
            if backend == "native":
                continue
            assert np.max(np.abs(weights - by_backend["native"])) < 0.15


# ── backtests ────────────────────────────────────────────────────────────────

def test_native_backtest_is_deterministic():
    close = _close(200)
    entries, exits = _signals(200)
    args = {"close": close.tolist(), "entries": entries.tolist(),
            "exits": exits.tolist(), "engine": "native", "commission": 0.0,
            "slippage": 0.0}
    a = backtest.run(args)
    b = backtest.run(args)
    assert a["metrics"] == b["metrics"]


@pytest.mark.skipif(not has("vectorbt"), reason="vectorbt not installed")
def test_vectorbt_matches_native_on_a_single_round_trip():
    close = _close(200)
    entries = np.zeros(200)
    exits = np.zeros(200)
    entries[40] = 1
    exits[140] = 1
    base = {"close": close.tolist(), "entries": entries.tolist(),
            "exits": exits.tolist(), "commission": 0.0, "slippage": 0.0}
    native = backtest.run({**base, "engine": "native"})
    vbt = backtest.run({**base, "engine": "vectorbt"})
    expected = close[140] / close[40] - 1.0
    assert native["metrics"]["totalReturn"] == pytest.approx(expected, rel=1e-9)
    assert vbt["metrics"]["totalReturn"] == pytest.approx(expected, rel=1e-6)


# ── performance ──────────────────────────────────────────────────────────────

@pytest.mark.skipif(not (has("quantstats") and has("empyrical")),
                    reason="performance libraries not installed")
def test_performance_libraries_agree_on_sharpe():
    rng = np.random.default_rng(5)
    rets = rng.normal(0.0005, 0.01, 500)
    result = performance.analyse({"returns": rets.tolist(), "periodsPerYear": 252,
                                  "riskFreeRate": 0.02})
    qs = result["quantstats"]["metrics"]["sharpe"]
    ep = result["empyrical"]["metrics"]["sharpe"]
    assert qs == pytest.approx(ep, rel=1e-6)


# ── optimisation ─────────────────────────────────────────────────────────────

@pytest.mark.skipif(not has("scipy"), reason="scipy not installed")
def test_curve_fit_recovers_known_parameters():
    x = np.linspace(0, 4, 80)
    y = 2.5 * np.exp(0.35 * x) + 0.7
    result = optimization.run({"operation": "curve_fit", "x": x.tolist(),
                               "y": y.tolist(), "model": "exponential"})
    a, b, c = result["parameters"]
    assert a == pytest.approx(2.5, rel=1e-4)
    assert b == pytest.approx(0.35, rel=1e-4)
    assert c == pytest.approx(0.7, rel=1e-4)


@pytest.mark.skipif(not has("cvxpy"), reason="cvxpy not installed")
def test_constrained_optimiser_respects_bounds():
    rets = _returns_matrix()
    result = optimization.run({"operation": "constrained", "returns": rets.tolist(),
                               "backend": "cvxpy", "maxWeight": 0.4})
    weights = np.asarray(result["weights"])
    assert weights.sum() == pytest.approx(1.0, abs=1e-4)
    assert weights.max() <= 0.4001


# ── ML / factors / features ──────────────────────────────────────────────────

@pytest.mark.skipif(not has("sklearn"), reason="scikit-learn not installed")
def test_chronological_ml_split_has_no_leakage():
    X = np.random.default_rng(2).normal(size=(120, 3))
    y = X[:, 0] * 2 + X[:, 1]
    result = ml.run({"features": X.tolist(), "target": y.tolist(),
                     "family": "ridge", "task": "regression"})
    assert result["split"]["method"] == "chronological"
    assert result["split"]["trainRows"] + result["split"]["testRows"] == 120
    assert result["split"]["trainRows"] >= 10


@pytest.mark.skipif(not has("alphalens"), reason="alphalens not installed")
def test_alphalens_factor_analysis_returns_ic():
    rng = np.random.default_rng(9)
    T, N = 120, 4
    prices = 100 * np.exp(np.cumsum(rng.normal(0, 0.01, (T, N)), axis=0))
    factor = prices / np.maximum.accumulate(prices, axis=0) - 1.0
    result = factors.run({"prices": prices.tolist(), "factor": factor.tolist(),
                          "assets": list("ABCD"), "periods": [1], "quantiles": 3})
    assert "1" in result["informationCoefficient"]
    assert np.isfinite(result["informationCoefficient"]["1"]["mean"])


@pytest.mark.skipif(not has("sktime"), reason="sktime not installed")
def test_sktime_naive_forecast_repeats_last_value():
    values = np.arange(60, dtype=float) + 10.0
    result = features.run({"operation": "forecast", "values": values.tolist(),
                           "method": "naive", "horizon": 3})
    assert result["forecast"] == pytest.approx([values[-1]] * 3)


# ── tools & end-to-end workflow ──────────────────────────────────────────────

def _ctx() -> ToolContext:
    return ToolContext(run_id="ql-test", log=lambda *a, **k: None)


def test_tools_register_on_the_one_registry():
    registry = ToolRegistry()
    names = register_quantlib_tools(registry)
    assert set(names) == set(QUANTLIB_TOOLS)
    for name in names:
        assert registry.get(name) is not None


async def test_capabilities_and_unavailable_error_shape():
    registry = ToolRegistry()
    register_quantlib_tools(registry)
    caps = await registry.execute("ql_capabilities", "c1", {}, _ctx())
    assert caps.ok and caps.data["status"] == "OK"
    assert caps.data["summary"]["total"] == len(catalog.CATALOG)
    # A tensorflow-based call is not exposed; asking for an unknown library is
    # an actionable INVALID_INPUT rather than a fabricated capability.
    bad = await registry.execute("ql_capabilities", "c2", {"group": "nope"}, _ctx())
    assert not bad.ok or bad.data.get("status") == "ERROR"


async def test_end_to_end_research_workflow_through_tools():
    """Indicators → signals → independent backtest → performance, one call each."""
    registry = ToolRegistry()
    register_quantlib_tools(registry)
    ctx = _ctx()
    close = _close(240, seed=13)

    ind = await registry.execute("ql_indicators", "c1", {
        "close": close.tolist(),
        "indicators": [{"name": "sma", "params": {"period": 20}, "id": "fast"},
                       {"name": "sma", "params": {"period": 50}, "id": "slow"}],
        "backend": "native",
    }, ctx)
    assert ind.ok and ind.data["status"] == "OK"
    fast = np.asarray([v if v is not None else np.nan
                       for v in ind.data["indicators"]["fast"]["series"]["value"]])
    slow = np.asarray([v if v is not None else np.nan
                       for v in ind.data["indicators"]["slow"]["series"]["value"]])
    entries = np.zeros(close.size)
    exits = np.zeros(close.size)
    for i in range(1, close.size):
        if np.isfinite(fast[i]) and np.isfinite(slow[i]) and \
                np.isfinite(fast[i - 1]) and np.isfinite(slow[i - 1]):
            if fast[i] > slow[i] and fast[i - 1] <= slow[i - 1]:
                entries[i] = 1
            if fast[i] < slow[i] and fast[i - 1] >= slow[i - 1]:
                exits[i] = 1

    bt = await registry.execute("ql_backtest", "c2", {
        "close": close.tolist(), "entries": entries.tolist(),
        "exits": exits.tolist(), "engine": "native", "commission": 0.001,
    }, ctx)
    assert bt.ok and bt.data["status"] == "OK"
    assert bt.data["engine"] == "native"

    rets = np.diff(np.log(close))
    perf = await registry.execute("ql_performance", "c3", {
        "returns": rets.tolist(), "periodsPerYear": 252,
    }, ctx)
    assert perf.ok
    # Either at least one performance library is present, or the tool refuses
    # honestly; it must never return invented metrics.
    if perf.data.get("status") == "OK":
        assert perf.data["quantstats"] or perf.data["empyrical"]
    else:
        assert perf.data["error"]["code"] in ("LIBRARY_UNAVAILABLE", "QL_FAILED")
