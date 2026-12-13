"""Unit tests for Purged K-Fold CV, Triple-Barrier labeling, and Cross-Sectional Panel Ops."""

from __future__ import annotations

import math

from harness.ml.quant_cv import purged_kfold_splits, triple_barrier_labels
from harness.quant.panel_ops import (
    rank_ic,
    sector_neutralize,
    winsorize_cross_section,
    zscore_cross_section,
)


def test_purged_kfold_splits_enforces_purge_and_embargo() -> None:
    folds = purged_kfold_splits(100, n_splits=5, purge_gap=3, embargo_pct=0.05)
    assert len(folds) == 5
    # Middle fold: test is [40..59]; train must exclude [37..67]
    mid = folds[2]
    assert mid.test_indices[0] == 40 and mid.test_indices[-1] == 59
    for forbidden in range(37, 68):
        assert forbidden not in mid.train_indices


def test_triple_barrier_labels_detects_pt_sl_and_vertical() -> None:
    # Upward breakout -> +1, downward drop -> -1, flat -> 0
    up = triple_barrier_labels([100.0, 101.0, 103.0], pt_mult=2.0, sl_mult=1.0, max_holding=5, volatility=0.01)
    assert up[0].label == 1 and up[0].exit_index == 2

    down = triple_barrier_labels([100.0, 98.5, 99.0], pt_mult=2.0, sl_mult=1.0, max_holding=5, volatility=0.01)
    assert down[0].label == -1 and down[0].exit_index == 1

    flat = triple_barrier_labels([100.0, 100.2, 100.1], pt_mult=2.0, sl_mult=1.0, max_holding=2, volatility=0.01)
    assert flat[0].label == 0


def test_cross_sectional_panel_ops() -> None:
    raw = {"A": 1.0, "B": 2.0, "C": 3.0, "D": 100.0}
    win = winsorize_cross_section(raw, lower_q=0.0, upper_q=0.75)
    assert win["D"] < 100.0

    z = zscore_cross_section({"A": 1.0, "B": 2.0, "C": 3.0})
    assert math.isclose(sum(z.values()), 0.0, abs_tol=1e-9)

    neut = sector_neutralize(
        {"AAPL": 10.0, "MSFT": 20.0, "JPM": 5.0, "BAC": 15.0},
        {"AAPL": "Tech", "MSFT": "Tech", "JPM": "Fin", "BAC": "Fin"},
    )
    assert neut == {"AAPL": -5.0, "MSFT": 5.0, "JPM": -5.0, "BAC": 5.0}

    ic = rank_ic({"A": 1.0, "B": 2.0, "C": 3.0, "D": 4.0}, {"A": 0.01, "B": 0.02, "C": 0.03, "D": 0.04})
    assert ic is not None and math.isclose(ic, 1.0, abs_tol=1e-9)
