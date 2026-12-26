"""Unit tests for dynamic prefix-replay and structural leakage detection."""

from __future__ import annotations

import numpy as np
import pandas as pd

from harness.quant.leakage_replay import (
    detect_leakage_correlation,
    detect_leakage_structural,
    replay_positions_prefix_check,
)


def test_prefix_replay_passes_for_causal_strategy() -> None:
    bars = [float(i) for i in range(40)]

    def causal(seq: list[float]) -> np.ndarray:
        arr = np.asarray(seq, dtype=float)
        out = np.zeros_like(arr)
        for i in range(1, len(arr)):
            out[i] = 1.0 if arr[i] > arr[i - 1] else -1.0
        return out

    res = replay_positions_prefix_check(causal, bars, causal(bars))
    assert res["status"] == "OK"
    assert res["passed"] is True
    assert len(res["checkedCuts"]) == 3


def test_prefix_replay_catches_full_sample_normalization() -> None:
    rng = np.random.default_rng(7)
    bars = list(rng.normal(100.0, 5.0, size=60))

    def leaky(seq: list[float]) -> np.ndarray:
        arr = np.asarray(seq, dtype=float)
        return (arr - arr.mean()) / (arr.std() + 1e-9)

    res = replay_positions_prefix_check(leaky, bars, leaky(bars))
    assert res["status"] == "OK"
    assert res["passed"] is False
    assert "unstable_positions" in res["reason"]
    assert res["firstDivergenceIndex"] == 0


def test_prefix_replay_unavailable_on_short_input() -> None:
    res = replay_positions_prefix_check(lambda s: s, [1.0, 2.0, 3.0], [1.0, 2.0, 3.0])
    assert res["status"] == "UNAVAILABLE"
    assert res["passed"] is None


def test_structural_leakage_distinguishes_causal_vs_centered() -> None:
    idx = pd.date_range("2024-01-01", periods=120, freq="D")
    rng = np.random.default_rng(42)
    df = pd.DataFrame({"close": 100.0 + np.cumsum(rng.normal(0, 1, size=120))}, index=idx)

    def causal_ma(data: pd.DataFrame) -> pd.Series:
        return data["close"].rolling(5).mean()

    def leaky_ma(data: pd.DataFrame) -> pd.Series:
        return data["close"].rolling(5, center=True).mean()

    assert not detect_leakage_structural(causal_ma, df, probe_points=10, truncate_horizon=5).has_leakage
    bad = detect_leakage_structural(leaky_ma, df, probe_points=10, truncate_horizon=5)
    assert bad.status == "OK"
    assert bad.has_leakage


def test_correlation_leakage_flags_forward_reference() -> None:
    rng = np.random.default_rng(1)
    target = pd.Series(rng.normal(0, 1, size=500))
    features = pd.DataFrame({
        "clean": target.shift(1),
        "leaky": target.shift(-1),
    })
    report = detect_leakage_correlation(features, target)
    assert report.has_leakage
    assert any("leaky" in p for p in report.problems)
    assert not any("clean" in p for p in report.problems)
