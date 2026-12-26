"""Meta-labeling (Lopez de Prado, Advances in Financial Machine Learning, ch. 3).

1. A primary strategy emits a directional side in `{-1, +1}`.
2. A secondary binary classifier takes regime/context features and predicts
   whether acting on the primary side will be profitable (`1` = act, `0` = skip).

Uses a standalone L2-regularized logistic regression solved with SciPy so there
is no sklearn or PyTorch dependency. Any estimator exposing `.fit(X, y)` and
`.predict_proba(X)` can be plugged into `MetaLabeler`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np
import pandas as pd

__all__ = [
    "BinaryClassifier",
    "LogisticBinaryClassifier",
    "MetaLabeler",
    "meta_label_targets",
]


class BinaryClassifier(Protocol):
    """Minimal protocol for a meta-label secondary classifier."""

    def fit(self, X: np.ndarray, y: np.ndarray) -> "BinaryClassifier": ...
    def predict_proba(self, X: np.ndarray) -> np.ndarray: ...


def _sigmoid(logits: np.ndarray) -> np.ndarray:
    clipped = np.clip(logits, -500.0, 500.0)
    return 1.0 / (1.0 + np.exp(-clipped))


@dataclass
class LogisticBinaryClassifier:
    """Standalone L2-regularized logistic regression via SciPy L-BFGS-B."""

    l2: float = 1.0
    max_iter: int = 200
    coef_: np.ndarray | None = field(default=None, init=False)

    def fit(self, X: np.ndarray, y: np.ndarray) -> "LogisticBinaryClassifier":
        from scipy.optimize import minimize

        X_arr = np.asarray(X, dtype=float)
        y_arr = np.asarray(y, dtype=float)
        if X_arr.ndim != 2:
            raise ValueError("X must be 2-D.")
        if X_arr.shape[0] != y_arr.shape[0]:
            raise ValueError("X and y row counts must match.")
        if X_arr.shape[0] == 0:
            raise ValueError("X must contain at least one row.")

        n, d = X_arr.shape
        design = np.column_stack([np.ones(n), X_arr])

        def loss(w: np.ndarray) -> float:
            logits = np.clip(design @ w, -500.0, 500.0)
            log_likelihood = np.sum(y_arr * logits - np.logaddexp(0.0, logits))
            reg = 0.5 * self.l2 * np.sum(w[1:] ** 2)
            return float(-log_likelihood / n + reg / n)

        def grad(w: np.ndarray) -> np.ndarray:
            p = _sigmoid(design @ w)
            base = design.T @ (p - y_arr) / n
            base[1:] += self.l2 * w[1:] / n
            return base

        result = minimize(
            loss,
            x0=np.zeros(d + 1),
            jac=grad,
            method="L-BFGS-B",
            options={"maxiter": self.max_iter},
        )
        self.coef_ = result.x
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        if self.coef_ is None:
            raise RuntimeError("Call fit() before predict_proba().")
        X_arr = np.asarray(X, dtype=float)
        design = np.column_stack([np.ones(X_arr.shape[0]), X_arr])
        p = _sigmoid(design @ self.coef_)
        return np.column_stack([1.0 - p, p])


@dataclass
class MetaLabeler:
    """Secondary act/skip filter trained on top of a primary directional signal."""

    classifier: BinaryClassifier = field(default_factory=LogisticBinaryClassifier)
    threshold: float = 0.5
    min_observations: int = 50
    _feature_names: list[str] = field(default_factory=list, init=False, repr=False)

    def fit(
        self,
        primary_side: pd.Series,
        forward_returns: pd.Series,
        features: pd.DataFrame,
    ) -> "MetaLabeler":
        """Train the meta-classifier on `y = 1` iff `primary_side * fwd > 0`."""
        df = pd.concat(
            [primary_side.rename("side"), forward_returns.rename("fwd"), features],
            axis=1,
        ).dropna()
        if len(df) < self.min_observations:
            raise ValueError(
                f"Need at least {self.min_observations} aligned observations to fit a meta-labeler "
                f"(got {len(df)})."
            )
        y = ((df["side"] * df["fwd"]) > 0).astype(float).to_numpy()
        feature_cols = [c for c in df.columns if c not in ("side", "fwd")]
        X = df[feature_cols].to_numpy(dtype=float)
        self.classifier.fit(X, y)
        self._feature_names = feature_cols
        return self

    def predict(self, features: pd.DataFrame) -> pd.Series:
        """Return probability that acting on the primary side will be profitable."""
        if not self._feature_names:
            raise RuntimeError("Call fit() before predict().")
        X = features[self._feature_names].to_numpy(dtype=float)
        mask = np.isfinite(X).all(axis=1)
        probs = np.full(len(features), np.nan, dtype=float)
        if mask.any():
            probs[mask] = self.classifier.predict_proba(X[mask])[:, 1]
        return pd.Series(probs, index=features.index, name="meta_probability")

    def apply(
        self,
        primary_side: pd.Series,
        features: pd.DataFrame,
    ) -> pd.Series:
        """Zero out primary positions where meta-probability is below `threshold`."""
        probs = self.predict(features)
        act_mask = (probs >= self.threshold).astype(float)
        return primary_side.fillna(0.0) * act_mask.reindex(primary_side.index).fillna(0.0)


def meta_label_targets(
    primary_side: pd.Series,
    forward_returns: pd.Series,
) -> pd.Series:
    """Binary target series: `1.0` where primary direction made money, `0.0` otherwise."""
    return ((primary_side * forward_returns) > 0).astype(float).where(~primary_side.isna())
