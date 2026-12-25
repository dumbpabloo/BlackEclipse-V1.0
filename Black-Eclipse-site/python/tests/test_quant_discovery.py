"""Method discovery: library, fit ranking, structure, synthesis, mining, persistence."""

from __future__ import annotations

import math

import numpy as np
import pytest

from harness.quant import fixtures as F
from harness.quant.discovery.diagnostics import analyze_structure
from harness.quant.discovery.hypotheses import generate_hypotheses
from harness.quant.discovery.library import (
    get_method_card,
    list_method_families,
    recommend_methods,
)
from harness.quant.discovery.miner import mine_methods
from harness.quant.discovery.synthesize import (
    build_combination,
    build_strategy,
    synthesize_method,
)
from harness.quant.discovery.taxonomy import FAMILIES
from harness.quant.errors import QuantError
from harness.quant.store import QuantStore
from harness.persistence import AgentMemoryStore


def test_library_covers_the_method_families():
    ids = {m["id"] for m in list_method_families()}
    assert len(FAMILIES) >= 12
    assert {"trend_ema_cross", "mean_reversion_bollinger", "momentum_cross_sectional",
            "pairs_cointegration", "carry_futures", "ml_direction",
            "options_income", "seasonality_calendar"} <= ids


def test_recommend_methods_is_explainable_and_ranked():
    result = recommend_methods({
        "assetClass": "equities", "horizon": "swing", "objective": "growth",
        "riskTolerance": "medium", "symbol": "AAPL",
    }, limit=4)
    recs = result["recommendations"]
    assert len(recs) == 4
    assert recs[0]["fitScore"] >= recs[-1]["fitScore"]
    assert recs[0]["reasons"]
    assert "starterSpec" in result


def test_method_card_has_playbook_and_example():
    card = get_method_card("trend_ema_cross", symbol="AAPL")
    assert "playbook" in card
    assert card["playbook"]["where_it_fails"]
    assert card["exampleSpec"]["strategy"]["id"]


def test_synthesize_each_supported_builder_is_valid():
    for method_id in ("trend_ema_cross", "trend_donchian_breakout",
                      "mean_reversion_bollinger", "mean_reversion_rsi",
                      "volatility_breakout"):
        result = synthesize_method(method_id, symbol="AAPL")
        assert result["valid"], (method_id, result["issues"])


def test_synthesized_futures_symbol_is_valid():
    """A gold futures symbol must not fail on its asset class.

    `infer_asset_class` used to return "futures" while the validator's
    SUPPORTED_ASSET_CLASSES spells it "future", so every GC=F synthesis came
    back valid=False and the build stopped before a backtest.
    """
    result = synthesize_method("trend_donchian_breakout", symbol="GC=F")
    assert result["valid"], result["issues"]
    assert result["spec"]["asset_class"] == "future"


def test_non_spec_methods_refuse_honestly():
    with pytest.raises(QuantError):
        build_strategy("momentum_cross_sectional", symbol="AAPL")


def test_playbook_renders_the_actual_rules():
    from harness.quant.playbook import build_playbook

    spec = build_strategy("trend_ema_cross", symbol="AAPL")
    book = build_playbook(spec, symbol="AAPL",
                          method_family={"thesis": "trend", "failure_modes": ["whipsaw"]})
    assert book["entry"] and book["exit"]
    assert book["positionSizing"]
    assert book["whenItFails"] == ["whipsaw"]
    assert book["execution"]["commission"]
    assert "not investment advice" in book["disclaimer"].lower()


def test_combine_methods_produces_a_new_valid_spec():
    spec = build_combination("trend_ema_cross", "volatility_breakout", symbol="AAPL")
    assert spec["derivedFrom"] == ["trend_ema_cross", "volatility_breakout"]
    assert spec["strategy"]["id"] != "trend_ema_cross"


def test_structure_identifies_trend_and_mean_reversion():
    trend = analyze_structure(F.bull_market("T", n=260))
    assert trend["structure"] in ("trending", "drifting")
    assert trend["candidateMethods"]

    rng = np.random.default_rng(21)
    rows = []
    x = 0.0
    for i in range(260):
        x = 0.7 * x + float(rng.normal(0, 0.01))
        px = 100 * math.exp(x)
        rows.append({"timestamp": f"2024-{1 + (i // 28) % 12:02d}-{1 + i % 28:02d}",
                     "open": px, "high": px * 1.01, "low": px * 0.99,
                     "close": px, "volume": 1000})
    mean_rev = analyze_structure(rows)
    assert mean_rev["structure"] in ("mean_reverting", "volatility_clustered")
    assert mean_rev["metrics"]["meanReversionHalfLifeBars"] is not None


def test_hypotheses_have_acceptance_and_invalidation():
    diag = analyze_structure(F.bull_market("T", n=260))
    result = generate_hypotheses(diag, symbol="T")
    assert result["hypotheses"]
    for h in result["hypotheses"]:
        assert h["acceptance"] and h["invalidation"] and h["test"]


def test_miner_is_bounded_and_reports_real_trials():
    rows = F.bull_market("MINE", n=320)
    result = mine_methods(rows, symbol="MINE", max_trials=6, oos_fraction=0.3)
    assert result["trialCount"] <= 6
    assert result["isBars"] + result["oosBars"] == 320
    assert "allTrials" in result and "deflatedSharpe" in result


def test_discovered_methods_persist(tmp_path):
    store = QuantStore(AgentMemoryStore(str(tmp_path / "am.db")),
                       artifact_root=str(tmp_path / "art"))
    method = store.save_method(
        name="EMA + breakout filter", method_family="trend_ema_cross",
        spec=build_strategy("trend_ema_cross", symbol="AAPL"),
        evidence={"trialCount": 6, "oosSharpe": 1.1},
    )
    assert method["status"] == "discovered"
    assert store.list_methods()[0]["id"] == method["id"]
    promoted = store.promote_method(method["id"], "validated")
    assert promoted["status"] == "validated"
    with pytest.raises(QuantError):
        store.promote_method(method["id"], "made_up")


def test_discovery_load_rows_passes_store_kwarg():
    """Regression: _load_rows used to pass dataset_store= instead of store=."""
    import asyncio
    import inspect
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, patch

    from harness.quant import datasets, discovery_tools

    sig = inspect.signature(datasets.dataset_from_strategy)
    assert "store" in sig.parameters
    assert "dataset_store" not in sig.parameters

    fake_store = object()
    fake_series = SimpleNamespace(
        length=1,
        timestamps=["2026-01-01T00:00:00"],
        open=[100.0], high=[101.0], low=[99.0], close=[100.5], volume=[1000.0],
    )
    fake_dataset = SimpleNamespace(series={"BTC-USD": fake_series})
    mock_fetch = AsyncMock(return_value=fake_dataset)
    ctx = SimpleNamespace(market_gateway=object(), dataset_store=fake_store)

    with patch.object(datasets, "dataset_from_strategy", mock_fetch):
        rows, series = asyncio.run(
            discovery_tools._load_rows(ctx, "BTC-USD", "1d", "2026-01-01", "2026-01-02")
        )

    assert len(rows) == 1
    assert series is fake_series
    kwargs = mock_fetch.await_args.kwargs
    assert "dataset_store" not in kwargs
    assert kwargs["store"] is fake_store


def test_all_harness_quant_calls_use_valid_kwargs():
    """Fail CI if any harness module passes an unknown kwarg to a quant function."""
    import ast
    from pathlib import Path

    harness = Path(__file__).resolve().parents[1] / "harness"
    mods: dict[str, dict[str, tuple[set[str], bool, int]]] = {}
    for py in (harness / "quant").rglob("*.py"):
        rel = py.relative_to(harness).with_suffix("")
        mod = "harness." + ".".join(rel.parts)
        tree = ast.parse(py.read_text(encoding="utf-8"))
        funcs: dict[str, tuple[set[str], bool, int]] = {}
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                args = node.args
                params = {a.arg for a in args.posonlyargs + args.args + args.kwonlyargs}
                funcs[node.name] = (params, args.kwarg is not None, node.lineno)
        mods[mod] = funcs

    bad: list[str] = []
    for py in harness.rglob("*.py"):
        try:
            tree = ast.parse(py.read_text(encoding="utf-8"))
        except SyntaxError:
            continue
        rel = py.relative_to(harness).with_suffix("")
        cur_pkg = ".".join(("harness." + ".".join(rel.parts)).split(".")[:-1])

        imports: dict[str, tuple[str, str]] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module is not None:
                if node.level == 0:
                    tmod = node.module
                else:
                    parts = cur_pkg.split(".")
                    base = parts[: len(parts) - (node.level - 1)]
                    tmod = ".".join(base) + "." + node.module
                if tmod in mods:
                    for alias in node.names:
                        if alias.name in mods[tmod]:
                            imports[alias.asname or alias.name] = (tmod, alias.name)

        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in imports:
                tmod, tname = imports[node.func.id]
                params, has_kwarg, def_line = mods[tmod][tname]
                if has_kwarg:
                    continue
                for kw in node.keywords:
                    if kw.arg is not None and kw.arg not in params:
                        bad.append(
                            f"{py.relative_to(harness)}:{node.lineno} "
                            f"{node.func.id}(..., {kw.arg}=...) [def {tmod}:{def_line}]"
                        )

    assert not bad, "Invalid keyword argument(s) in harness -> quant calls:\n" + "\n".join(bad)
