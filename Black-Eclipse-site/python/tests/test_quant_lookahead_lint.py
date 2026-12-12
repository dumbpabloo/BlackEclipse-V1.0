"""Static look-ahead linter and its SDK-runtime wiring."""

from __future__ import annotations

from harness.quant import fixtures as F
from harness.quant.lookahead_lint import lint_strategy_source
from harness.quant.sdk_runtime import run_strategy_source


def _codes(report):
    return {f["code"] for f in report["findings"]}


def test_clean_strategy_is_ok():
    src = (
        "from harness.quant.sdk import Strategy\n"
        "class S(Strategy):\n"
        "    name = 's'\n"
        "    def on_data(self, ctx, bar):\n"
        "        if bar.close > bar.open:\n"
        "            ctx.buy(weight=0.5)\n"
    )
    report = lint_strategy_source(src)
    assert report["ok"] is True
    assert report["blocking"] == 0 and report["findings"] == []


def test_negative_shift_blocks():
    report = lint_strategy_source("x = close.shift(-1)\n")
    assert report["ok"] is False and "LA001" in _codes(report)
    assert report["blocking"] == 1


def test_negative_roll_via_keyword_blocks():
    report = lint_strategy_source("x = np.roll(close, shift=-2)\n")
    assert report["ok"] is False and "LA001" in _codes(report)


def test_positive_shift_is_allowed():
    report = lint_strategy_source("x = close.shift(1)\n")
    assert report["ok"] is True and report["findings"] == []


def test_centered_rolling_blocks():
    report = lint_strategy_source("x = close.rolling(20, center=True).mean()\n")
    assert report["ok"] is False and "LA002" in _codes(report)


def test_backfill_warns_but_not_blocking():
    report = lint_strategy_source("x = close.bfill()\n")
    assert report["ok"] is True and "LA003" in _codes(report)
    assert report["blocking"] == 0 and report["warning"] == 1


def test_scaler_fit_warns():
    report = lint_strategy_source(
        "from sklearn.preprocessing import StandardScaler\n"
        "scaler = StandardScaler()\n"
        "z = scaler.fit_transform(panel)\n"
    )
    assert "LA004" in _codes(report)
    assert report["ok"] is True  # full-sample transforms are a warning, not a hard block


def test_syntax_error_raises():
    try:
        lint_strategy_source("def broken(:\n    pass\n")
    except SyntaxError:
        return
    raise AssertionError("expected SyntaxError")


ROWS = {"TESTUSDT": F.bull_market("TESTUSDT", n=120)}
_LEAKY = (
    "from harness.quant.sdk import Strategy\n"
    "class S(Strategy):\n"
    "    name='s'\n"
    "    def on_data(self, ctx, bar):\n"
    "        future = bar.close.shift(-1)\n"
    "        ctx.buy(weight=0.5)\n"
)


def test_runtime_block_refuses_leaky_source():
    result, err = run_strategy_source(_LEAKY, ROWS, symbols=["TESTUSDT"], lint="block")
    assert result is None
    assert err is not None and err["code"] == "SDK_LOOKAHEAD_LEAK"


def test_runtime_warn_attaches_warning():
    clean = (
        "from harness.quant.sdk import Strategy\n"
        "class S(Strategy):\n"
        "    name='s'\n"
        "    def on_data(self, ctx, bar):\n"
        "        if ctx.position().is_flat:\n"
        "            ctx.buy(weight=0.5)\n"
    )
    result, err = run_strategy_source(clean, ROWS, symbols=["TESTUSDT"], lint="warn")
    assert err is None, err
    assert result is not None and result.status == "OK"
    assert not any(w.get("code", "").startswith("LA") for w in result.warnings)


def test_runtime_off_skips_lint():
    result, err = run_strategy_source(_LEAKY, ROWS, symbols=["TESTUSDT"],
                                      lint="off", timeout_s=30)
    # The strategy runs (bar.close is a float, `.shift` raises at run time), so we
    # only assert the linter did not pre-empt it with SDK_LOOKAHEAD_LEAK.
    assert err is None or err["code"] != "SDK_LOOKAHEAD_LEAK"
