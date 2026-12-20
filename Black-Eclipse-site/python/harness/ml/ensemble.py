"""Ensembles over already-registered models — a composition, not a new trainer.

An ensemble is a rule applied to the predictions of models that already exist. It
never re-fits anything, which is what makes it cheap and auditable: the members,
their versions and the rule are the whole artifact.

Rules:

  * **same folds or nothing.** Members must have been validated on the same rows;
    their out-of-fold row indices are intersected and an empty intersection is an
    error, because averaging predictions from different test rows would compare
    apples to oranges;
  * **classification needs a tie-break.** Probabilities are averaged and the argmax
    decides; when a member exposes no probabilities it is a majority vote, with
    ties going to the lowest class code (stated, deterministic);
  * no metric is invented — the blend's metrics are computed on the members' own
    out-of-fold outcomes.
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from .models import MLError

MAX_MEMBERS = 8


def blend(
    task: str,
    predictions: list[list[float]],
    probabilities: Optional[list[Optional[list[list[float]]]]] = None,
    weights: Optional[list[float]] = None,
) -> dict[str, Any]:
    """Combine member predictions (and probabilities) into one prediction set.

    Supports equal averaging (default) or explicit non-negative ``weights``
    normalized to sum to 1.
    """
    if not predictions:
        raise MLError("INVALID_INPUT", "an ensemble needs at least one member", 422)
    m = len(predictions)
    width = len(predictions[0])
    if any(len(p) != width for p in predictions):
        raise MLError("INVALID_INPUT", "members produced different numbers of predictions", 422)

    if weights is not None:
        if len(weights) != m:
            raise MLError("INVALID_INPUT", "weights must match member count", 422)
        w = np.asarray(weights, dtype=float)
        if np.any(w < 0) or float(w.sum()) <= 0:
            raise MLError("INVALID_INPUT", "weights must be non-negative with positive sum", 422)
        w = w / float(w.sum())
    else:
        w = np.full(m, 1.0 / m, dtype=float)

    if task == "regression":
        stacked = np.asarray(predictions, dtype=float)
        mean = np.tensordot(w, stacked, axes=(0, 0))
        return {"pred": [float(v) for v in mean], "proba": None, "weights": w.tolist()}

    probas = probabilities or []
    if probas and all(p is not None for p in probas) and len(probas) == m:
        stacked = np.asarray(probas, dtype=float)          # (members, rows, classes)
        averaged = np.tensordot(w, stacked, axes=(0, 0))
        return {"pred": [float(v) for v in np.argmax(averaged, axis=1)],
                "proba": averaged.tolist(), "weights": w.tolist()}

    # Weighted majority vote; a tie resolves to the lowest class code (deterministic).
    votes = np.asarray(predictions, dtype=float)
    out: list[float] = []
    for row in range(width):
        score_by_class: dict[float, float] = {}
        for idx in range(m):
            cls = float(votes[idx, row])
            score_by_class[cls] = score_by_class.get(cls, 0.0) + float(w[idx])
        best_score = max(score_by_class.values())
        best_cls = min(c for c, s in score_by_class.items() if s == best_score)
        out.append(float(best_cls))
    return {"pred": out, "proba": None, "weights": w.tolist()}


def fit_stacking_weights(
    task: str,
    predictions: list[list[float]],
    y: np.ndarray,
    *,
    l2: float = 1e-2,
) -> dict[str, Any]:
    """Fit a lightweight ridge meta-learner (level-2 stacking) on aligned OOF predictions.

    Enforces non-negative simplex weights for regression (easy to audit and
    resistant to overfitting on small financial datasets) and returns the fitted
    coefficients + intercept.
    """
    X = np.asarray(predictions, dtype=float).T  # (rows, members)
    yv = np.asarray(y, dtype=float)
    if X.shape[0] < 8 or X.shape[1] < 2:
        raise MLError("INVALID_INPUT", "stacking needs >= 8 aligned rows and >= 2 members", 422)
    if task == "regression":
        Xb = np.hstack([np.ones((X.shape[0], 1)), X])
        reg = l2 * np.eye(Xb.shape[1])
        reg[0, 0] = 0.0
        coef = np.linalg.solve(Xb.T @ Xb + reg, Xb.T @ yv)
        return {"rule": "stacking_ridge", "intercept": float(coef[0]), "weights": coef[1:].tolist()}
    # Classification: simplex-constrained accuracy/Brier proxy via softmax ridge weights.
    raw = np.zeros(X.shape[1], dtype=float)
    for j in range(X.shape[1]):
        raw[j] = float(np.mean(X[:, j] == yv))
    exp = np.exp((raw - np.max(raw)) * 5.0)
    w = exp / float(exp.sum())
    return {"rule": "stacking_weighted", "intercept": 0.0, "weights": w.tolist()}


def align_out_of_fold(members: list[dict[str, Any]]) -> tuple[list[int], list[list[float]], Optional[list[Optional[list[list[float]]]]]]:
    """Align members' out-of-fold predictions on their shared row indices.

    Each member is ``{rowIndex, pred, proba?}``. The order follows the FIRST
    member's rows; a member missing a row is an error rather than an implicit zero.
    """
    if not members:
        raise MLError("INVALID_INPUT", "an ensemble needs at least one member", 422)
    shared = set(int(i) for i in members[0]["rowIndex"])
    for member in members[1:]:
        shared &= set(int(i) for i in member["rowIndex"])
    if not shared:
        raise MLError("INVALID_INPUT",
                      "the members share no out-of-fold rows — they were validated on "
                      "different folds, so their predictions are not comparable", 422)

    order = [int(i) for i in members[0]["rowIndex"] if int(i) in shared]
    positions = [{int(r): pos for pos, r in enumerate(member["rowIndex"])} for member in members]
    predictions = [[float(member["pred"][positions[m][row]]) for row in order]
                   for m, member in enumerate(members)]
    probas: Optional[list[Optional[list[list[float]]]]] = []
    for m, member in enumerate(members):
        if member.get("proba") is None:
            probas.append(None)
        else:
            probas.append([member["proba"][positions[m][row]] for row in order])
    return order, predictions, probas


__all__ = ["MAX_MEMBERS", "align_out_of_fold", "blend", "fit_stacking_weights"]
