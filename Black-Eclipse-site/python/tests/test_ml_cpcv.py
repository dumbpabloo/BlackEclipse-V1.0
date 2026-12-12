"""Combinatorial purged cross-validation (CPCV) folds + paths."""

from __future__ import annotations

import numpy as np
import pytest

from harness.ml.models import MLError, SplitSpec
from harness.ml.splits import (
    assert_no_leakage,
    build_splits,
    cpcv_paths,
    cpcv_summary,
)


def _labels(t, horizon=0):
    idx = np.arange(t, dtype=int)
    return idx, idx + horizon


def test_cpcv_k1_one_fold_per_group():
    t = 60
    ls, le = _labels(t)
    folds = build_splits(SplitSpec(method="combinatorial_purged", n_splits=6), ls, le)
    assert len(folds) == 6
    assert all(f["nTest"] == 10 for f in folds)
    assert_no_leakage(folds, ls, le)
    summary = cpcv_summary(folds, n_groups=6, k_test=1)
    assert summary["nPaths"] == 1
    assert summary["nFolds"] == 6


def test_cpcv_k2_combinatorics_and_paths():
    t = 60
    ls, le = _labels(t)
    folds = build_splits(
        SplitSpec(method="combinatorial_purged", n_splits=6, n_test_groups=2), ls, le)
    assert len(folds) == 15  # C(6, 2)
    paths = cpcv_paths(folds, n_groups=6, k_test=2)
    assert len(paths) == 5  # C(5, 1)
    # Each path never repeats a group, and every fold lands in exactly one path.
    assigned = sorted(f for p in paths for f in p["folds"])
    assert assigned == [f["index"] for f in folds]
    for p in paths:
        assert len(p["groups"]) == len(set(p["groups"]))
    summary = cpcv_summary(folds, n_groups=6, k_test=2)
    assert summary["nPaths"] == 5
    assert_no_leakage(folds, ls, le)


def test_cpcv_purges_overlapping_labels():
    t = 80
    ls, le = _labels(t, horizon=5)  # labels extend 5 rows; neighbours overlap
    folds = build_splits(
        SplitSpec(method="combinatorial_purged", n_splits=8, n_test_groups=1,
                  purge=True, embargo=2), ls, le)
    assert any(f["nPurged"] > 0 for f in folds)
    assert any(f["nEmbargoed"] > 0 for f in folds)
    assert_no_leakage(folds, ls, le)


def test_cpcv_rejects_too_many_combinations():
    ls, le = _labels(120)
    with pytest.raises(MLError):
        build_splits(SplitSpec(method="combinatorial_purged", n_splits=12, n_test_groups=6), ls, le)


def test_cpcv_rejects_k_ge_n():
    ls, le = _labels(60)
    with pytest.raises(MLError):
        build_splits(SplitSpec(method="combinatorial_purged", n_splits=4, n_test_groups=4), ls, le)


def test_paths_require_test_groups():
    ls, le = _labels(40)
    folds = build_splits(SplitSpec(method="purged_kfold", n_splits=4), ls, le)
    with pytest.raises(MLError):
        cpcv_paths(folds, n_groups=4, k_test=1)
