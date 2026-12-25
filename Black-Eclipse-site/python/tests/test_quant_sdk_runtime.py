"""Managed SDK runtime: real subprocess isolation, limits, honest failures."""

from __future__ import annotations

from harness.quant import fixtures as F
from harness.quant.sdk_runtime import run_strategy_source

ROWS = {"TESTUSDT": F.bull_market("TESTUSDT", n=200)}

STRATEGY = """
from harness.quant.sdk import Strategy

class Sub(Strategy):
    name = "sub"
    def initialize(self, ctx):
        ctx.declare_indicator("fast", "ema", {"period": 5})
        ctx.declare_indicator("slow", "ema", {"period": 20})
    def on_data(self, ctx, bar):
        f = ctx.indicator("fast"); s = ctx.indicator("slow")
        if f is None or s is None:
            return
        if ctx.position().is_flat and f > s:
            ctx.buy(weight=0.9)
        elif not ctx.position().is_flat and f < s:
            ctx.close()
"""


def test_runtime_runs_source_in_subprocess():
    result, err = run_strategy_source(STRATEGY, ROWS, symbols=["TESTUSDT"], timeout_s=60)
    assert err is None, err
    assert result is not None and result.status == "OK"
    assert result.observability["barsProcessed"] > 0


def test_runtime_reports_module_error():
    result, err = run_strategy_source("raise RuntimeError('boom')", ROWS, symbols=["TESTUSDT"])
    assert result is None
    assert err is not None and err["code"] == "SDK_STRATEGY_ERROR"
    assert "boom" in err["message"]


def test_runtime_reports_on_data_error():
    src = (
        "from harness.quant.sdk import Strategy\n"
        "class S(Strategy):\n"
        "    name='s'\n"
        "    def on_data(self, ctx, bar):\n"
        "        raise ValueError('bad bar')\n"
    )
    result, err = run_strategy_source(src, ROWS, symbols=["TESTUSDT"])
    assert result is None
    assert err is not None and err["code"] == "SDK_STRATEGY_ERROR"
    assert "bad bar" in err["message"]


def test_runtime_enforces_timeout():
    result, err = run_strategy_source("while True:\n    pass\n", ROWS,
                                      symbols=["TESTUSDT"], timeout_s=2)
    assert result is None
    assert err is not None and err["code"] == "SDK_TIMEOUT"


def test_sandbox_selection_and_docker_command(monkeypatch):
    from harness.quant import sdk_runtime as R

    assert R.resolve_sandbox("process") == "process"
    monkeypatch.delenv("HARNESS_QUANT_SDK_DOCKER_IMAGE", raising=False)
    assert R.resolve_sandbox("auto") == "process"
    monkeypatch.setenv("HARNESS_QUANT_SDK_DOCKER_IMAGE", "quantsdk:latest")
    monkeypatch.setattr(R, "docker_available", lambda: True)
    assert R.resolve_sandbox("auto") == "docker"
    cmd = R.docker_command("quantsdk:latest", "/tmp/x", "input.json", "output.json")
    assert cmd[:2] == ["docker", "run"]
    assert "--network" in cmd and cmd[cmd.index("--network") + 1] == "none"
    assert "/tmp/x:/work" in cmd


def test_runtime_rejects_empty_source():
    result, err = run_strategy_source("   ", ROWS, symbols=["TESTUSDT"])
    assert result is None
    assert err is not None and err["code"] == "SDK_EMPTY_SOURCE"


def test_reference_examples_run_in_runtime():
    for name, cls in (("ma_crossover", "MaCrossover"),
                      ("mean_reversion", "MeanReversion"),
                      ("vol_target_trend", "VolTargetTrend")):
        src = f"from harness.quant.examples.{name} import {cls}\n"
        result, err = run_strategy_source(src, ROWS, symbols=["TESTUSDT"], timeout_s=60)
        assert err is None, (name, err)
        assert result is not None and result.status == "OK", name


def test_runtime_rehydrates_qualification_and_zero_trade_diagnostics():
    from harness.quant.diagnostics import diagnose_experiment_data
    from harness.quant.tools import _render_result

    src = (
        "from harness.quant.sdk import Strategy\n"
        "class Silent(Strategy):\n"
        "    name='silent'\n"
        "    def initialize(self, ctx):\n"
        "        ctx.log('initialized silent')\n"
        "    def on_data(self, ctx, bar):\n"
        "        pass\n"
    )
    result, err = run_strategy_source(src, ROWS, symbols=["TESTUSDT"], timeout_s=60)
    assert err is None
    assert result is not None
    assert result.metrics["trade_count"] == 0
    assert result.metrics_qualified is False
    assert result.qualification.get("reasons")
    assert result.manifest

    rendered = _render_result(result, "exp_test")
    assert "ZERO TRADES — engine counters:" in rendered
    assert "barsProcessed=" in rendered
    assert "initialized silent" in rendered

    report = diagnose_experiment_data(
        {"id": "exp_test", "metrics": result.metrics},
        result.to_dict(include_series=False),
    )
    assert report["issues"][0]["kind"] == "zero_trades"
    assert "barsProcessed=" in report["issues"][0]["evidence"]
    assert "initialized silent" in report["logs"]
