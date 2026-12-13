"""Financial ML Cross-Validation & Labeling Primitives.

Implements two institutional financial-ML essentials (Lopez de Prado):
1. `purged_kfold_splits`: Purged & Embargoed K-Fold CV preventing label-overlap
   leakage between train and test folds.
2. `triple_barrier_labels`: Profit-taking, stop-loss, and vertical time-barrier
   labeling (+1 / -1 / 0) for meta-labeling and supervised alpha models.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence


@dataclass(frozen=True)
class PurgedFold:
    fold: int
    train_indices: list[int]
    test_indices: list[int]


@dataclass(frozen=True)
class BarrierOutcome:
    index: int
    exit_index: int
    label: int  # +1 take-profit, -1 stop-loss, 0 vertical barrier
    ret: float


def purged_kfold_splits(
    n_samples: int,
    *,
    n_splits: int = 5,
    purge_gap: int = 0,
    embargo_pct: float = 0.01,
) -> list[PurgedFold]:
    """Generate leakage-safe Purged & Embargoed K-Fold index splits."""
    if n_splits < 2:
        raise ValueError("n_splits must be >= 2")
    if n_samples < n_splits:
        raise ValueError("n_samples must be >= n_splits")
    if purge_gap < 0:
        raise ValueError("purge_gap must be >= 0")

    embargo = max(0, int(n_samples * embargo_pct))
    fold_size = n_samples // n_splits
    folds: list[PurgedFold] = []

    for k in range(n_splits):
        test_start = k * fold_size
        test_end = n_samples if k == n_splits - 1 else (k + 1) * fold_size
        test_idx = list(range(test_start, test_end))

        purge_left = max(0, test_start - purge_gap)
        embargo_right = min(n_samples, test_end + purge_gap + embargo)

        train_idx = [
            i for i in range(n_samples)
            if i < purge_left or i >= embargo_right
        ]
        folds.append(PurgedFold(fold=k, train_indices=train_idx, test_indices=test_idx))

    return folds


def triple_barrier_labels(
    prices: Sequence[float],
    *,
    pt_mult: float = 2.0,
    sl_mult: float = 1.0,
    max_holding: int = 10,
    volatility: Sequence[float] | float = 0.01,
) -> list[BarrierOutcome]:
    """Compute triple-barrier labels (+1 PT, -1 SL, 0 vertical) over a price series."""
    n = len(prices)
    if n < 2:
        return []
    outcomes: list[BarrierOutcome] = []

    for i in range(n - 1):
        p0 = float(prices[i])
        if p0 <= 0:
            continue
        vol = float(volatility[i]) if isinstance(volatility, Sequence) else float(volatility)
        upper = p0 * (1.0 + pt_mult * vol) if pt_mult > 0 else float("inf")
        lower = p0 * (1.0 - sl_mult * vol) if sl_mult > 0 else float("-inf")
        end = min(n - 1, i + max(1, max_holding))

        label = 0
        exit_idx = end
        for j in range(i + 1, end + 1):
            pj = float(prices[j])
            if pj >= upper:
                label = 1
                exit_idx = j
                break
            if pj <= lower:
                label = -1
                exit_idx = j
                break

        ret = (float(prices[exit_idx]) - p0) / p0
        outcomes.append(BarrierOutcome(index=i, exit_index=exit_idx, label=label, ret=ret))

    return outcomes


__all__ = [
    "BarrierOutcome",
    "PurgedFold",
    "purged_kfold_splits",
    "triple_barrier_labels",
]
