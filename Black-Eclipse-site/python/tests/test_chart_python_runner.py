"""Tests for the QuantPad-style Python Quant Model runtime and drawings wiring."""

from __future__ import annotations

import math

import pytest

from harness.chart_tools.manifest import validate_tool
from harness.chart_tools.model_examples import MODEL_EXAMPLES
from harness.chart_tools.python_runner import (
    clear_model_cache,
    run_python_model,
    validate_python_model,
)
from harness.chart_tools.service import ChartToolService
from harness.chart_tools.store import ChartToolStore
from harness.code import sandbox as sandbox_mod
from harness.code.execution import interpreter_path
from harness.persistence import AgentMemoryStore


def _has_analysis_runner() -> bool:
    """These execution tests need the vendored analysis sandbox interpreter."""
    try:
        sandbox_mod.select_backend()
    except sandbox_mod.SandboxUnavailable:
        return False
    return bool(interpreter_path())


requires_analysis_runner = pytest.mark.skipif(
    not _has_analysis_runner(), reason="sandbox/interpreter unavailable",
)


def _sample_bars(n: int = 80) -> list[dict]:
    bars = []
    px = 100.0
    t0 = 1_700_000_000_000
    for i in range(n):
        drift = 0.25 * math.sin(i / 6.0) + 0.08
        o = px
        c = px + drift
        h = max(o, c) + 0.6
        l = min(o, c) - 0.6
        bars.append({
            "time": t0 + i * 3_600_000,
            "open": round(o, 4),
            "high": round(h, 4),
            "low": round(l, 4),
            "close": round(c, 4),
            "volume": 1000.0 + (i % 10) * 50.0,
        })
        px = c
    return bars


def test_validate_python_model_rules():
    ok_src = "import numpy as np\ndef run(ctx):\n    ctx.overlay.line('c', ctx.bars_df()['close'])\n"
    norm, errors, warnings = validate_python_model(ok_src)
    assert errors == []
    assert warnings == []
    assert "source" in norm

    _, errors_syntax, _ = validate_python_model("def run(ctx):\n    x = (")
    assert any("syntax error" in e.lower() for e in errors_syntax)

    _, errors_missing, _ = validate_python_model("def helper():\n    pass\n")
    assert any("def run(ctx):" in e for e in errors_missing)

    _, errors_import, _ = validate_python_model("import os\ndef run(ctx):\n    pass\n")
    assert len(errors_import) > 0

    _, errors_la, warnings_la = validate_python_model(
        "def run(ctx):\n    df = ctx.bars_df()\n    fut = df['close'].shift(-1)\n"
    )
    assert errors_la == []
    assert any("lookahead" in w.lower() for w in warnings_la)


def test_validate_tool_accepts_python_model():
    payload = {
        "manifest": {
            "id": "demo-py-model",
            "name": "Demo Py Model",
            "version": "1.0.0",
            "kind": "model",
            "description": "Test python model",
            "dataNeeds": ["bars"],
            "render": {"mode": "python"},
        },
        "source": {
            "source": "def run(ctx):\n    ctx.overlay.line('c', ctx.bars_df()['close'])\n",
        },
    }
    validated, issues = validate_tool(payload)
    assert issues == []
    assert validated["mode"] == "python"
    assert validated["manifest"]["kind"] == "model"


@pytest.mark.parametrize("model", MODEL_EXAMPLES, ids=[m["slug"] for m in MODEL_EXAMPLES])
def test_flagship_models_validate(model):
    _, errors, _ = validate_python_model(model["source"])
    assert errors == []


@requires_analysis_runner
@pytest.mark.parametrize("model", MODEL_EXAMPLES, ids=[m["slug"] for m in MODEL_EXAMPLES])
def test_flagship_models_execute_in_sandbox(model):
    bars = _sample_bars(100)
    res = run_python_model(
        slug=model["slug"],
        version=model["version"],
        manifest=model["manifest"],
        source=model["source"],
        symbol="BTCUSDT",
        market="CRYPTO",
        timeframe="1H",
        bars=bars,
        use_cache=False,
    )
    assert res["ok"] is True, f"{model['slug']} failed: {res}"
    assert res["diagnostics"]["provenance"]["isEvidence"] is False
    assert res.get("overlay") or res.get("panes") or res.get("monitor")


@requires_analysis_runner
def test_run_python_model_and_cache(tmp_path):
    clear_model_cache()
    bars = _sample_bars(80)
    kalman = next(m for m in MODEL_EXAMPLES if m["slug"] == "kalman-trend-bands")
    res1 = run_python_model(
        slug=kalman["slug"],
        version=kalman["version"],
        manifest=kalman["manifest"],
        source=kalman["source"],
        symbol="BTCUSDT",
        market="CRYPTO",
        timeframe="1H",
        bars=bars,
        params={"bandSigma": 2.0},
    )
    assert res1["ok"] is True, res1
    assert res1["cached"] is False
    assert res1["diagnostics"]["provenance"]["isEvidence"] is False
    assert res1.get("overlay") is not None
    assert len(res1.get("panes") or []) == 1
    assert res1.get("monitor") is not None
    # Verify band + regime primitives were emitted
    draw_types = {cmd["t"] for cmd in res1["overlay"]["display"]}
    assert "band" in draw_types
    assert "regime" in draw_types

    # Second identical call hits LRU cache
    res2 = run_python_model(
        slug=kalman["slug"],
        version=kalman["version"],
        manifest=kalman["manifest"],
        source=kalman["source"],
        symbol="BTCUSDT",
        market="CRYPTO",
        timeframe="1H",
        bars=bars,
        params={"bandSigma": 2.0},
    )
    assert res2["ok"] is True
    assert res2["cached"] is True


def test_drawings_state_and_patch_wiring(tmp_path):
    mem = AgentMemoryStore(tmp_path / "agent-memory.db")
    try:
        store = ChartToolStore(mem)
        svc = ChartToolService(store)

        saved_state = svc.set_state({
            "symbol": "AAPL",
            "market": "US",
            "timeframe": "1D",
            "chartType": "candlestick",
            "drawings": [{"id": "d1", "type": "horizontal", "points": []}],
            "barCount": 250,
        })
        assert saved_state["state"]["drawings"] == [{"id": "d1", "type": "horizontal", "points": []}]
        assert saved_state["state"]["barCount"] == 250

        patched = svc.layout_update({
            "drawingsPatch": {
                "op": "add",
                "drawings": [{"id": "ai-lvl-1", "type": "horizontal", "origin": "ai"}],
                "ids": [],
            }
        })
        assert patched["layoutPatch"]["patch"]["drawingsPatch"]["op"] == "add"
        assert len(patched["layoutPatch"]["patch"]["drawingsPatch"]["drawings"]) == 1

        # Built-in models are accessible via get_tool() and snapshot()
        snap = svc.snapshot()
        assert len(snap["models"]) == 5
        model = svc.get_tool("zscore-mean-reversion")
        assert model["manifest"]["render"]["mode"] == "python"
    finally:
        mem.close()
