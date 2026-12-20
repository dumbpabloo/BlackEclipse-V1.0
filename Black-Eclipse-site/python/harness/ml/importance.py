"""Model-agnostic permutation importance — explain any family, no SHAP dependency.

Trees expose a split-based importance; a linear model, a k-means centroid set and
an optional torch MLP do not. Permutation importance works for all of them and
measures the same thing everywhere: how much the model's quality drops when one
feature's values are shuffled, which destroys that feature's information while
keeping its distribution.

Rules:

  * measured on the FINAL HOLDOUT rows only (never on rows the model was fitted on);
  * the metric is explicit (accuracy for classification, -RMSE for regression) and
    reported with the block it was measured on;
  * deterministic — the shuffle is seeded, and the same data gives the same numbers;
  * `None` when the holdout is too small to mean anything, rather than a confident
    number computed from a handful of rows.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import numpy as np

MIN_ROWS = 30


def _score(task: str, y: np.ndarray, pred: np.ndarray) -> float:
    if task == "classification":
        return float(np.mean(np.asarray(y) == np.asarray(pred)))
    return -float(np.sqrt(np.mean((np.asarray(y, dtype=float) - np.asarray(pred, dtype=float)) ** 2)))


def permutation_importance(
    predict: Callable[[np.ndarray], np.ndarray],
    X: np.ndarray,
    y: np.ndarray,
    *,
    task: str,
    seed: int = 42,
    n_repeats: int = 5,
    feature_names: Optional[list[str]] = None,
) -> Optional[dict[str, Any]]:
    """Drop in the holdout metric when each feature is shuffled.

    ``None`` when the holdout has fewer than ``MIN_ROWS`` rows or no features —
    an importance from a toy sample is noise wearing a number.
    """
    X = np.asarray(X, dtype=float)
    y = np.asarray(y, dtype=float)
    if X.ndim != 2 or X.shape[0] < MIN_ROWS or X.shape[1] == 0:
        return None
    names = feature_names or [f"f{i}" for i in range(X.shape[1])]
    if len(names) != X.shape[1]:
        names = [f"f{i}" for i in range(X.shape[1])]

    metric_name = "accuracy" if task == "classification" else "negativeRmse"
    baseline = _score(task, y, predict(X))
    rng = np.random.default_rng(seed)

    per_feature: dict[str, dict[str, float]] = {}
    for index, name in enumerate(names):
        drops = []
        for _ in range(max(1, int(n_repeats))):
            shuffled = X.copy()
            rng.shuffle(shuffled[:, index])
            drops.append(baseline - _score(task, y, predict(shuffled)))
        per_feature[name] = {"mean": float(np.mean(drops)), "std": float(np.std(drops, ddof=0))}

    ranked = sorted(per_feature.items(), key=lambda item: -item[1]["mean"])
    return {
        "method": "permutation",
        "metric": metric_name,
        "baseline": baseline,
        "rows": int(X.shape[0]),
        "nRepeats": int(max(1, int(n_repeats))),
        "features": dict(ranked),
    }


def compute_shap_summary(
    model: Any,
    X: np.ndarray,
    *,
    feature_names: Optional[list[str]] = None,
    max_rows: int = 250,
    seed: int = 42,
) -> Optional[dict[str, Any]]:
    """Bounded holdout SHAP summary (mean |SHAP| per feature).

    Uses ``TreeExplainer`` when supported (GBDT/RF), falling back to a model-
    agnostic ``Explainer`` on a deterministic subsample. Returns ``None`` when
    ``shap`` is not installed or the holdout is too small — never fabricates.
    """
    try:
        import shap  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return None
    X = np.asarray(X, dtype=float)
    if X.ndim != 2 or X.shape[0] < MIN_ROWS or X.shape[1] == 0:
        return None
    names = feature_names or [f"f{i}" for i in range(X.shape[1])]
    if len(names) != X.shape[1]:
        names = [f"f{i}" for i in range(X.shape[1])]
    estimator = getattr(model, "_est", model)
    n_take = min(int(max(1, max_rows)), int(X.shape[0]))
    if n_take < X.shape[0]:
        rng = np.random.default_rng(seed)
        idx = np.sort(rng.choice(X.shape[0], size=n_take, replace=False))
        sample = X[idx]
    else:
        sample = X
    try:
        try:
            explainer = shap.TreeExplainer(estimator)
            raw = explainer.shap_values(sample)
        except Exception:  # noqa: BLE001
            explainer = shap.Explainer(model.predict, sample[: min(50, sample.shape[0])])
            raw = explainer(sample).values
        arr = np.asarray(raw, dtype=float)
        if arr.ndim == 3:
            mean_abs = np.mean(np.abs(arr), axis=(0, 2))
        elif arr.ndim == 2:
            mean_abs = np.mean(np.abs(arr), axis=0)
        else:
            mean_abs = np.mean(np.abs(arr), axis=0).ravel()
        if mean_abs.size != len(names) or not np.all(np.isfinite(mean_abs)):
            return None
        ranked = sorted(
            ((str(name), float(val)) for name, val in zip(names, mean_abs)),
            key=lambda item: -item[1],
        )
        return {
            "method": "shap",
            "explainer": type(explainer).__name__,
            "sampleRows": int(sample.shape[0]),
            "meanAbs": dict(ranked),
        }
    except Exception:  # noqa: BLE001
        return None


__all__ = ["MIN_ROWS", "compute_shap_summary", "permutation_importance"]
