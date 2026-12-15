"""Inference input contract for registered ML models.

Keeps the width/finiteness check in one place so every predictor (single model,
ensemble member and the agent tool) refuses a malformed matrix by name instead of
broadcasting it into a bogus prediction.
"""

from __future__ import annotations

from typing import Any

import numpy as np


def validate_feature_matrix(loaded: dict[str, Any], X: Any) -> np.ndarray:
    """Return a finite 2-D matrix whose width matches the model, or raise."""
    from .models import MLError
    from ..stats.base import INVALID_INPUT

    try:
        arr = np.asarray(X, dtype=float)
    except (TypeError, ValueError) as exc:
        raise MLError(INVALID_INPUT, f"features must be numeric: {exc}", 422) from exc
    if arr.ndim != 2:
        raise MLError(INVALID_INPUT, "features must be a 2-D matrix", 422)
    feature_names = list(loaded.get("featureNames") or [])
    expected = len(feature_names)
    if expected and arr.shape[1] != expected:
        labels = ", ".join(feature_names[:8]) + ("..." if expected > 8 else "")
        raise MLError(
            INVALID_INPUT,
            f"model {loaded.get('modelId') or ''} expects {expected} feature(s) "
            f"({labels}) but received {arr.shape[1]} column(s)",
            422,
        )
    if not np.isfinite(arr).all():
        raise MLError(
            INVALID_INPUT,
            "features contain NaN or infinite values; impute/clean inputs before inference",
            422,
        )
    return arr