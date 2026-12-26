"""Unit tests for dependency-free MetaLabeler."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from harness.quant.meta_labeling import (
    LogisticBinaryClassifier,
    MetaLabeler,
    meta_label_targets,
)


def test_meta_labeler_filters_losing_regime() -> None:
    rng = np.random.default_rng(123)
    n = 300
    regime = rng.normal(0, 1, size=n)
    side = pd.Series(np.where(rng.random(n) > 0.5, 1.0, -1.0))
    # Primary wins strongly when regime > 0, loses when regime <= 0
    fwd = side * np.where(regime > 0, 0.02, -0.02)
    features = pd.DataFrame({"regime": regime})

    labeler = MetaLabeler(threshold=0.5)
    labeler.fit(side, fwd, features)
    filtered = labeler.apply(side, features)

    raw_mean = float((side * fwd).mean())
    filtered_mean = float((filtered * fwd).mean())
    assert filtered_mean > raw_mean
    assert filtered_mean > 0.008


def test_meta_labeler_guards_min_observations() -> None:
    side = pd.Series([1.0] * 10)
    fwd = pd.Series([0.01] * 10)
    feats = pd.DataFrame({"x": np.arange(10, dtype=float)})
    with pytest.raises(ValueError):
        MetaLabeler().fit(side, fwd, feats)


def test_meta_label_targets_and_nan_handling() -> None:
    side = pd.Series([1.0, -1.0, np.nan, 1.0])
    fwd = pd.Series([0.01, -0.02, 0.05, -0.01])
    y = meta_label_targets(side, fwd)
    assert y.iloc[0] == 1.0
    assert y.iloc[1] == 1.0
    assert pd.isna(y.iloc[2])
    assert y.iloc[3] == 0.0


def test_logistic_classifier_requires_fit() -> None:
    clf = LogisticBinaryClassifier()
    with pytest.raises(RuntimeError):
        clf.predict_proba(np.zeros((2, 2)))
