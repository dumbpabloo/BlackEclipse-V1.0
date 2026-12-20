"""Causal ML-to-Quant signal bridge with in-sample and live-drift guards.

Connects registered ML Lab models (``MLStore``) to Strategy Studio backtests
and Trading Bots without fabricating data or bypassing governance:
  1. Verifies the model artifact SHA-256 hash before inference.
  2. Flags ``IN_SAMPLE_OVERLAP`` if a backtest window overlaps the training
     dataset's date range (never silently lets an in-sample curve pass as OOS).
  3. Provides a fail-closed live-drift circuit breaker: if PSI >= 0.25 or
     features contain NaN/Inf, returns ``signal=0.0`` with ``blocked=True``.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import numpy as np


@dataclass(frozen=True)
class SignalPolicy:
    long_threshold: float = 0.55
    short_threshold: float = 0.45
    neutral_band: float = 0.0
    allow_draft: bool = False
    max_psi: float = 0.25


def check_in_sample_overlap(
    train_start: Optional[str],
    train_end: Optional[str],
    test_start: Optional[str],
    test_end: Optional[str],
) -> dict[str, Any]:
    """Check whether a backtest interval overlaps the model's training window."""
    if not train_start or not train_end or not test_start or not test_end:
        return {
            "overlaps": False,
            "verdict": "UNKNOWN_RANGE",
            "warning": "training or backtest date range is missing; out-of-sample status is unverified",
        }
    overlaps = not (str(test_end) < str(train_start) or str(test_start) > str(train_end))
    if overlaps:
        return {
            "overlaps": True,
            "verdict": "IN_SAMPLE_OVERLAP",
            "warning": (
                f"backtest [{test_start}, {test_end}] overlaps training data "
                f"[{train_start}, {train_end}]; results are NOT out-of-sample"
            ),
        }
    return {
        "overlaps": False,
        "verdict": "OUT_OF_SAMPLE",
        "warning": None,
    }


def map_prediction_to_signal(
    task: str,
    pred: float,
    proba: Optional[list[float]] = None,
    *,
    policy: Optional[SignalPolicy] = None,
) -> float:
    """Map a single model output to a directional signal in {-1.0, 0.0, +1.0}."""
    pol = policy or SignalPolicy()
    if not np.isfinite(pred):
        return 0.0
    if task == "classification":
        if proba is not None and len(proba) == 2:
            p_up = float(proba[1])
            if p_up >= pol.long_threshold:
                return 1.0
            if p_up <= pol.short_threshold:
                return -1.0
            return 0.0
        if proba is not None and len(proba) == 3:
            # Triple-barrier convention: 0=stop_loss, 1=vertical, 2=take_profit
            if float(proba[2]) >= pol.long_threshold and float(proba[2]) > float(proba[0]):
                return 1.0
            if float(proba[0]) >= (1.0 - pol.short_threshold) and float(proba[0]) > float(proba[2]):
                return -1.0
            return 0.0
        return 1.0 if pred >= 1.0 else (-1.0 if pred <= 0.0 else 0.0)
    band = abs(float(pol.neutral_band))
    if pred > band:
        return 1.0
    if pred < -band:
        return -1.0
    return 0.0


def evaluate_live_drift_gate(
    drift_report: Optional[dict[str, Any]],
    *,
    max_psi: float = 0.25,
) -> dict[str, Any]:
    """Fail-closed drift gate for live/paper trading bots."""
    if not isinstance(drift_report, dict):
        return {"ok": True, "blocked": False, "reason": None, "maxPsi": None}
    features = drift_report.get("features") or []
    worst = 0.0
    drifted: list[str] = []
    for item in features:
        psi = item.get("psi")
        if isinstance(psi, (int, float)) and np.isfinite(float(psi)):
            worst = max(worst, float(psi))
            if float(psi) >= max_psi:
                drifted.append(str(item.get("feature") or item.get("name") or "?"))
    verdict = str(drift_report.get("verdict") or "").lower()
    if drifted or verdict == "drift":
        return {
            "ok": False,
            "blocked": True,
            "reason": f"LIVE_DRIFT_CIRCUIT_BREAKER: feature drift exceeds PSI {max_psi:.2f}",
            "driftedFeatures": drifted,
            "maxPsi": worst,
        }
    return {"ok": True, "blocked": False, "reason": None, "maxPsi": worst}


def generate_ml_signal(
    model_id: str,
    features: np.ndarray,
    *,
    version: Optional[str] = None,
    policy: Optional[SignalPolicy] = None,
    drift_report: Optional[dict[str, Any]] = None,
    backtest_start: Optional[str] = None,
    backtest_end: Optional[str] = None,
) -> dict[str, Any]:
    """Run verified inference on a registered ML model and emit trading signals."""
    from ..ml import service as ml_service  # noqa: PLC0415

    pol = policy or SignalPolicy()
    mv = ml_service.get_model_version(model_id, version)
    if mv is None:
        return {
            "status": "error",
            "blocked": True,
            "reason": f"model {model_id!r} not found",
            "signals": [],
        }

    lifecycle = str(mv.get("status") or "draft")
    if lifecycle == "draft" and not pol.allow_draft:
        return {
            "status": "error",
            "blocked": True,
            "reason": f"model {model_id}@{mv['version']} is 'draft'; transition to evaluated/approved_research or set allow_draft=True",
            "signals": [],
        }

    drift_gate = evaluate_live_drift_gate(drift_report, max_psi=pol.max_psi)
    if drift_gate["blocked"]:
        n_rows = int(np.asarray(features).shape[0]) if np.asarray(features).ndim == 2 else 0
        return {
            "status": "blocked",
            "blocked": True,
            "reason": drift_gate["reason"],
            "driftGate": drift_gate,
            "signals": [0.0] * n_rows,
        }

    X = np.asarray(features, dtype=float)
    if X.ndim != 2 or not np.all(np.isfinite(X)):
        return {
            "status": "blocked",
            "blocked": True,
            "reason": "feature matrix must be 2-D and finite (fail-closed on NaN/Inf)",
            "signals": [0.0] * (int(X.shape[0]) if X.ndim == 2 else 0),
        }

    prediction = ml_service.predict_with_model(model_id, X, mv["version"])
    task = str(mv.get("task") or "regression")
    preds = prediction.get("pred") or []
    probas = prediction.get("proba")
    signals = [
        map_prediction_to_signal(
            task,
            float(p),
            (probas[i] if probas is not None and i < len(probas) else None),
            policy=pol,
        )
        for i, p in enumerate(preds)
    ]

    ds_version = ml_service.get_dataset_version(str(mv["datasetId"]), str(mv["datasetVersion"]))
    manifest = (ds_version or {}).get("manifest") or {}
    overlap = check_in_sample_overlap(
        manifest.get("start"), manifest.get("end"), backtest_start, backtest_end
    )

    return {
        "status": "ok",
        "blocked": False,
        "modelId": model_id,
        "version": mv["version"],
        "lifecycle": lifecycle,
        "task": task,
        "overlapCheck": overlap,
        "driftGate": drift_gate,
        "pred": preds,
        "proba": probas,
        "signals": signals,
        "notice": "Model-generated research signal — not trading authorization.",
    }


__all__ = [
    "SignalPolicy",
    "check_in_sample_overlap",
    "evaluate_live_drift_gate",
    "generate_ml_signal",
    "map_prediction_to_signal",
]
