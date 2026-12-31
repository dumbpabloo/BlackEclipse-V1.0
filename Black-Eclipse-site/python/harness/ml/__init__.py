"""Machine Learning Research Lab.

A deterministic, reproducible quantitative ML surface built on the SAME NumPy
core, persistence conventions and market-data path as the statistics, factor and
quant engines. It owns the full supervised-learning research workflow (and the
label-free clustering / anomaly tasks over the same feature matrix):

  * immutable, versioned datasets — `market` series through the ONE market
    gateway, or `records` (any tabular data supplied by the operator),
  * point-in-time-aware target construction (or no target at all, for an
    unsupervised task),
  * strictly chronological / walk-forward / purged cross-validation,
  * leakage-safe preprocessing and feature selection,
  * model adapters (pure-NumPy baselines, tree ensembles, seeded k-means and a
    robust anomaly scorer; optional scikit-learn / LightGBM / XGBoost when those
    wheels are installed),
  * evaluation, model artifacts with SHA-256 integrity, and lineage.

Design rules (see docs/ml-lab/ARCHITECTURE.md):

  * Never fabricate: a model family whose library is absent reports an honest
    `MODEL_UNAVAILABLE`; it is never silently replaced by a different model.
  * Every result is reproducible: dataset version, feature versions, split
    assignments, hyperparameters, dependency versions and seed travel with it.
  * Temporal correctness is a hard gate: features are only computed from data
    available at the prediction time, and the final test period is never used
    for model selection.

Exports resolve lazily so importing tool names does not load numpy at boot.
"""

from __future__ import annotations

from typing import Any

from .tool_names import ML_TOOLS

__all__ = ["ML_ENGINE_VERSION", "MLError", "ML_TOOLS"]


def __getattr__(name: str) -> Any:
    if name in ("ML_ENGINE_VERSION", "MLError"):
        from . import models  # noqa: PLC0415

        value = getattr(models, name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted({*globals(), *__all__})
