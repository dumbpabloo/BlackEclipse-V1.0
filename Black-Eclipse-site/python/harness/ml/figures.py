"""The ML Figure Kit — proper ML charts built from a stored run's own numbers.

A model report is not a table: a quant reads a fit by looking at it. This module
turns an out-of-fold run result into chart-engine `ChartSpec`s, so the ML Lab and
the chat draw the SAME deterministic figures the engine can validate:

* predicted vs actual, with the identity line and the engine's own least-squares
  fit and R-squared;
* residuals against prediction, and the residual distribution;
* a fold-by-fold metric;
* feature importance (permutation when measured, split-based otherwise);
* a confusion matrix, an ROC curve and a calibration curve for classification;
* the out-of-sample target distribution.

Rules inherited from the chart and ML engines, not restated in the UI:

* a figure is `computed`, never evidence;
* a metric that is not defined is `None`, never `0`;
* a figure that cannot be drawn raises :class:`FigureUnavailable` with the
  reason named — it is never an empty chart that looks like a measurement.

Nothing here trains, predicts or reads beyond the result it is handed.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Iterable, Optional

import numpy as np

from ..charts.scene import ChartMark, ChartPanel
from ..charts.spec import ChartSpec

#: The categorical palette the engine uses, so a figure matches every other
#: Eclipse chart.
BLUE = "#3b82f6"
AMBER = "#f59e0b"
VIOLET = "#8b5cf6"
ROSE = "#f43f5e"
TEAL = "#14b8a6"
FUCHSIA = "#d946ef"

SOURCE_LABEL = "Eclipse ML engine — computed"


class FigureUnavailable(ValueError):
    """A figure that cannot be drawn honestly, with the reason named."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class MLFigure:
    """One figure: the name a caller asks for, its spec, and why it is absent."""

    name: str
    title: str
    spec: Optional[dict[str, Any]]
    available: bool
    reason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title,
            "available": self.available,
            "reason": self.reason,
            "spec": self.spec,
        }


#: The figure vocabulary. `label` is the human title the UI shows.
FIGURE_CATALOG: dict[str, str] = {
    "predicted_vs_actual": "Predicted vs actual (out of sample)",
    "residuals": "Residuals vs prediction",
    "residual_distribution": "Residual distribution",
    "fold_metrics": "Metric by fold",
    "feature_importance": "Feature importance",
    "target_distribution": "Target distribution",
    "confusion_matrix": "Confusion matrix",
    "roc": "ROC curve (out of sample)",
    "calibration": "Calibration curve",
    "shap_summary": "SHAP feature attribution",
    "training_curve": "Training & validation loss curve",
}

#: The spellings a model reaches for. A requested name is mapped to the key the
#: builder knows instead of disappearing from the gallery without a word.
FIGURE_ALIASES: dict[str, str] = {
    "roc_curve": "roc",
    "roc-curve": "roc",
    "calibration_curve": "calibration",
    "calibration-curve": "calibration",
    "pred_vs_actual": "predicted_vs_actual",
    "prediction_vs_actual": "predicted_vs_actual",
    "residual_plot": "residuals",
    "residual_scatter": "residuals",
    "residual_histogram": "residual_distribution",
    "confusion": "confusion_matrix",
    "importance": "feature_importance",
    "feature_importances": "feature_importance",
    "fold": "fold_metrics",
    "folds": "fold_metrics",
    "metrics_by_fold": "fold_metrics",
    "target": "target_distribution",
    "shap": "shap_summary",
    "loss_curve": "training_curve",
    "learning_curve": "training_curve",
}


def canonical_figure_name(name: str) -> str:
    key = str(name or "").strip().lower()
    return FIGURE_ALIASES.get(key, key)


FIGURE_PRESETS: dict[str, tuple[str, ...]] = {
    "core": ("predicted_vs_actual", "residuals", "fold_metrics", "feature_importance"),
    "regression": (
        "predicted_vs_actual",
        "residuals",
        "residual_distribution",
        "fold_metrics",
        "feature_importance",
        "target_distribution",
    ),
    "classification": (
        "confusion_matrix",
        "roc",
        "calibration",
        "fold_metrics",
        "feature_importance",
        "target_distribution",
    ),
    "everything": tuple(FIGURE_CATALOG),
}

#: Figures that only a task can draw. Everything else is task-agnostic.
_TASK_FIGURES: dict[str, frozenset[str]] = {
    "regression": frozenset({
        "predicted_vs_actual", "residuals", "residual_distribution",
    }),
    "classification": frozenset({"confusion_matrix", "roc", "calibration"}),
}


def resolve_figures(requested: Optional[Iterable[str]], task: str) -> list[str]:
    """Expand presets, drop figures the task cannot draw, keep the order."""
    wanted: list[str] = []
    for raw in requested or ("core",):
        name = canonical_figure_name(str(raw or ""))
        if not name:
            continue
        if name in FIGURE_PRESETS:
            wanted.extend(FIGURE_PRESETS[name])
        else:
            # An explicitly requested unknown name is KEPT so the gallery says
            # it is not a figure this engine builds, instead of silently
            # returning nothing.
            wanted.append(name)
    other = frozenset(
        name
        for key, names in _TASK_FIGURES.items()
        if key != task
        for name in names
    )
    seen: set[str] = set()
    ordered: list[str] = []
    for name in wanted:
        if name in seen or name in other:
            continue
        seen.add(name)
        ordered.append(name)
    return ordered


def _spec(panels: list[ChartPanel], *, height: int = 420) -> dict[str, Any]:
    """Validate a figure against the chart contract before it is returned."""
    return ChartSpec(
        kind="scene",
        panels=panels,
        source=SOURCE_LABEL,
        theme="eclipse-dark",
        width=960,
        height=height,
    ).to_dict()


def _mark(**kwargs: Any) -> ChartMark:
    return ChartMark(**kwargs)


def _fold_metric(task: str, metrics: dict[str, Any]) -> Optional[float]:
    """The metric a fold chart should show for this task."""
    keys = ("r2", "accuracy", "macroF1", "rocAuc") if task == "classification" else ("r2", "rmse")
    for key in keys:
        value = metrics.get(key)
        if isinstance(value, (int, float)) and math.isfinite(float(value)):
            return float(value)
    return None


def _metric_label(task: str) -> str:
    return "accuracy" if task == "classification" else "R²"


def _oos_arrays(result: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
    oos = result.get("oos") or {}
    y = np.asarray([v for v in (oos.get("y") or [])], dtype=float)
    pred = np.asarray(
        [np.nan if v is None else float(v) for v in (oos.get("pred") or [])],
        dtype=float,
    )
    if y.size == 0 or pred.size == 0:
        raise FigureUnavailable("this run stored no out-of-fold predictions")
    count = min(y.size, pred.size)
    y, pred = y[:count], pred[:count]
    finite = np.isfinite(y) & np.isfinite(pred)
    y, pred = y[finite], pred[finite]
    if y.size < 2:
        raise FigureUnavailable(
            "fewer than two finite out-of-sample predictions; there is nothing to plot"
        )
    return y, pred


def _proba_positive(result: dict[str, Any], count: int) -> Optional[np.ndarray]:
    """The positive-class probability of a BINARY run, or None."""
    oos = result.get("oos") or {}
    raw = oos.get("proba") or []
    rows: list[Optional[float]] = []
    for item in raw[:count]:
        if isinstance(item, (list, tuple)) and len(item) >= 2 and item[1] is not None:
            rows.append(float(item[1]))
        else:
            rows.append(None)
    if not rows or any(v is None for v in rows):
        return None
    return np.asarray(rows, dtype=float)


def _class_labels(result: dict[str, Any], count: int) -> list[str]:
    labels = result.get("classLabels")
    if isinstance(labels, list) and len(labels) == count:
        return [str(label) for label in labels]
    return [str(index) for index in range(count)]


# ── The builders ─────────────────────────────────────────────────────────────


def _predicted_vs_actual(result: dict[str, Any]) -> dict[str, Any]:
    y, pred = _oos_arrays(result)
    low = float(min(float(np.min(y)), float(np.min(pred))))
    high = float(max(float(np.max(y)), float(np.max(pred))))
    marks = [
        _mark(
            type="regression", name="Out-of-sample", x=pred.tolist(), y=y.tolist(),
            color=BLUE,
        ),
        _mark(
            type="line", name="Perfect prediction", x=[low, high], y=[low, high],
            color=AMBER, style="dashed", width=1.5,
        ),
    ]
    return _spec([
        ChartPanel(
            title="Predicted vs actual",
            x_label="predicted",
            y_label="actual",
            marks=marks,
        )
    ])


def _residuals(result: dict[str, Any]) -> dict[str, Any]:
    y, pred = _oos_arrays(result)
    residual = y - pred
    marks = [
        _mark(
            type="scatter", name="Residual", x=pred.tolist(), y=residual.tolist(),
            color=VIOLET,
        ),
        _mark(
            type="rule", name="zero", y=[0.0], color=AMBER, style="dashed",
        ),
    ]
    return _spec([
        ChartPanel(
            title="Residual vs prediction",
            x_label="predicted",
            y_label="actual − predicted",
            marks=marks,
        )
    ])


def _residual_distribution(result: dict[str, Any]) -> dict[str, Any]:
    y, pred = _oos_arrays(result)
    residual = (y - pred).tolist()
    bins = max(5, min(40, int(round(math.sqrt(len(residual))))))
    return _spec([
        ChartPanel(
            title="Residual distribution",
            x_label="actual − predicted",
            y_label="count",
            marks=[
                _mark(type="histogram", name="Residual", values=residual, bins=bins, color=TEAL),
                _mark(type="rule", name="zero", y=[0.0], color=AMBER, style="dashed"),
            ],
        )
    ])


def _fold_metrics(result: dict[str, Any]) -> dict[str, Any]:
    task = str(result.get("task") or "regression")
    folds = [f for f in (result.get("folds") or []) if f.get("status") == "ok"]
    values: list[float] = []
    labels: list[str] = []
    for fold in folds:
        value = _fold_metric(task, fold.get("metrics") or {})
        if value is None:
            continue
        values.append(value)
        labels.append(f"Fold {int(fold.get('index', len(labels))) + 1}")
    if len(values) < 1:
        raise FigureUnavailable(f"no fold produced a {_metric_label(task)} to chart")
    mean = float(np.mean(values))
    return _spec([
        ChartPanel(
            title=f"{_metric_label(task)} by fold",
            y_label=_metric_label(task),
            marks=[
                _mark(type="bar", name=_metric_label(task), x=labels, y=values, color=BLUE),
                _mark(
                    type="rule", name=f"mean {mean:.3g}", y=[mean], color=AMBER,
                    style="dashed",
                ),
            ],
        )
    ])


def _importance_pairs(result: dict[str, Any]) -> list[tuple[str, float]]:
    permutation = result.get("finalPermutationImportance")
    features: dict[str, Any] = {}
    if isinstance(permutation, dict) and isinstance(permutation.get("features"), dict):
        for name, stat in permutation["features"].items():
            value = stat.get("mean") if isinstance(stat, dict) else stat
            if isinstance(value, (int, float)) and math.isfinite(float(value)):
                features[str(name)] = float(value)
    if not features:
        split = result.get("finalFeatureImportance")
        if isinstance(split, dict):
            for name, value in split.items():
                if isinstance(value, (int, float)) and math.isfinite(float(value)):
                    features[str(name)] = float(value)
    ranked = sorted(features.items(), key=lambda item: -abs(item[1]))[:20]
    return ranked


def _feature_importance(result: dict[str, Any]) -> dict[str, Any]:
    pairs = _importance_pairs(result)
    if not pairs:
        raise FigureUnavailable(
            "this run did not measure feature importance (the holdout may be too small)"
        )
    labels = [name for name, _ in pairs]
    values = [value for _, value in pairs]
    permutation = isinstance(result.get("finalPermutationImportance"), dict)
    return _spec([
        ChartPanel(
            title="Feature importance" + (" (permutation)" if permutation else ""),
            y_label="drop in quality" if permutation else "importance",
            marks=[_mark(type="bar", name="importance", x=labels, y=values, color=VIOLET)],
        )
    ])


def _target_distribution(result: dict[str, Any]) -> dict[str, Any]:
    y, _ = _oos_arrays(result)
    task = str(result.get("task") or "regression")
    if task == "classification":
        labels = _class_labels(result, int(np.max(y)) + 1)
        counts = [float(np.sum(y == index)) for index in range(len(labels))]
        return _spec([
            ChartPanel(
                title="Target distribution (out of sample)",
                y_label="rows",
                marks=[_mark(type="bar", name="rows", x=labels, y=counts, color=TEAL)],
            )
        ])
    bins = max(5, min(40, int(round(math.sqrt(y.size)))))
    return _spec([
        ChartPanel(
            title="Target distribution (out of sample)",
            x_label="target",
            y_label="count",
            marks=[_mark(type="histogram", name="target", values=y.tolist(), bins=bins, color=TEAL)],
        )
    ])


def _confusion_matrix(result: dict[str, Any]) -> dict[str, Any]:
    task = str(result.get("task") or "")
    if task != "classification":
        raise FigureUnavailable("a confusion matrix needs a classification run")
    metrics = result.get("pooledMetrics") or {}
    matrix = metrics.get("confusionMatrix")
    if not isinstance(matrix, list) or not matrix:
        raise FigureUnavailable("this run stored no confusion matrix")
    rows = [[float(value) for value in row] for row in matrix]
    labels = _class_labels(result, len(rows))
    return _spec([
        ChartPanel(
            title="Confusion matrix (out of sample)",
            x_label="predicted",
            y_label="actual",
            marks=[
                _mark(
                    type="heatmap", name="rows",
                    matrix=rows, row_labels=labels, col_labels=labels,
                )
            ],
        )
    ], height=460)


def _roc(result: dict[str, Any]) -> dict[str, Any]:
    y, _ = _oos_arrays(result)
    proba = _proba_positive(result, int(y.size))
    if proba is None:
        raise FigureUnavailable("an ROC curve needs a binary run with stored probabilities")
    positive = (y == 1).astype(float)
    if float(positive.sum()) == 0 or float(positive.sum()) == y.size:
        raise FigureUnavailable("the out-of-sample labels contain only one class")
    order = np.argsort(-proba, kind="mergesort")
    ranked = positive[order]
    tps = np.cumsum(ranked)
    fps = np.cumsum(1.0 - ranked)
    tpr = tps / max(float(tps[-1]), 1.0)
    fpr = fps / max(float(fps[-1]), 1.0)
    auc = float(np.trapezoid(tpr, fpr))
    x = [0.0] + fpr.tolist() + [1.0]
    yy = [0.0] + tpr.tolist() + [1.0]
    return _spec([
        ChartPanel(
            title=f"ROC (AUC = {auc:.3f})",
            x_label="false positive rate",
            y_label="true positive rate",
            marks=[
                _mark(
                    type="line", name="ROC", x=x, y=yy, color=BLUE, width=2,
                ),
                _mark(
                    type="line", name="chance", x=[0.0, 1.0], y=[0.0, 1.0],
                    color=AMBER, style="dashed", width=1.5,
                ),
            ],
        )
    ])


def _calibration(result: dict[str, Any]) -> dict[str, Any]:
    y, _ = _oos_arrays(result)
    proba = _proba_positive(result, int(y.size))
    if proba is None:
        raise FigureUnavailable("a calibration curve needs a binary run with stored probabilities")
    positive = (y == 1).astype(float)
    edges = np.linspace(0.0, 1.0, 11)
    index = np.clip(np.digitize(proba, edges[1:-1]), 0, 9)
    xs: list[float] = []
    ys: list[float] = []
    for bucket in range(10):
        mask = index == bucket
        if not bool(np.any(mask)):
            continue
        xs.append(float(np.mean(proba[mask])))
        ys.append(float(np.mean(positive[mask])))
    if len(xs) < 2:
        raise FigureUnavailable(
            "the out-of-sample probabilities fall in fewer than two bins; a curve would be a point"
        )
    return _spec([
        ChartPanel(
            title="Calibration (out of sample)",
            x_label="predicted probability",
            y_label="observed frequency",
            marks=[
                _mark(type="line", name="observed", x=xs, y=ys, color=BLUE, width=2),
                _mark(
                    type="line", name="perfectly calibrated", x=[0.0, 1.0], y=[0.0, 1.0],
                    color=AMBER, style="dashed", width=1.5,
                ),
            ],
        )
    ])


def _shap_summary(result: dict[str, Any]) -> dict[str, Any]:
    shap_data = result.get("finalShapSummary")
    if not isinstance(shap_data, dict) or not isinstance(shap_data.get("meanAbs"), dict):
        raise FigureUnavailable(
            "this run did not compute SHAP attributions (pass computeShap=true and install shap)"
        )
    items = sorted(
        ((str(k), float(v)) for k, v in shap_data["meanAbs"].items() if isinstance(v, (int, float)) and math.isfinite(float(v))),
        key=lambda item: -item[1],
    )[:20]
    if not items:
        raise FigureUnavailable("SHAP attribution returned no finite feature values")
    return _spec([
        ChartPanel(
            title=f"SHAP attribution ({shap_data.get('explainer', 'shap')})",
            y_label="mean |SHAP value|",
            marks=[_mark(type="bar", name="mean |SHAP|", x=[k for k, _ in items], y=[v for _, v in items], color=FUCHSIA)],
        )
    ])


def _training_curve(result: dict[str, Any]) -> dict[str, Any]:
    history = result.get("trainingHistory")
    if not isinstance(history, list) or len(history) < 2:
        raise FigureUnavailable(
            "this run recorded no epoch-by-epoch training curve (neural network models only)"
        )
    epochs = [int(h.get("epoch", i + 1)) for i, h in enumerate(history)]
    train_loss = [float(h["trainLoss"]) for h in history if h.get("trainLoss") is not None]
    if len(train_loss) != len(epochs):
        raise FigureUnavailable("training curve is incomplete")
    marks = [_mark(type="line", name="train loss", x=epochs, y=train_loss, color=BLUE, width=2)]
    val_loss = [h.get("valLoss") for h in history]
    if len(val_loss) == len(epochs) and all(isinstance(v, (int, float)) and math.isfinite(float(v)) for v in val_loss):
        marks.append(_mark(type="line", name="val loss", x=epochs, y=[float(v) for v in val_loss], color=AMBER, width=2))
    return _spec([
        ChartPanel(
            title="Training & validation loss curve",
            x_label="epoch",
            y_label="loss",
            marks=marks,
        )
    ])


_BUILDERS = {
    "predicted_vs_actual": _predicted_vs_actual,
    "residuals": _residuals,
    "residual_distribution": _residual_distribution,
    "fold_metrics": _fold_metrics,
    "feature_importance": _feature_importance,
    "target_distribution": _target_distribution,
    "confusion_matrix": _confusion_matrix,
    "roc": _roc,
    "calibration": _calibration,
    "shap_summary": _shap_summary,
    "training_curve": _training_curve,
}


def build_figure(result: dict[str, Any], name: str) -> MLFigure:
    """Build one figure from a stored run result (never from a fresh training)."""
    key = canonical_figure_name(str(name or ""))
    title = FIGURE_CATALOG.get(key)
    if title is None:
        return MLFigure(
            name=key,
            title=str(name or key),
            spec=None,
            available=False,
            reason=(
                f"{name!r} is not a figure this engine can build; choose one of: "
                + ", ".join(FIGURE_CATALOG)
            ),
        )
    builder = _BUILDERS[key]
    try:
        spec = builder(result)
    except FigureUnavailable as exc:
        return MLFigure(name=key, title=title, spec=None, available=False, reason=exc.reason)
    return MLFigure(name=key, title=title, spec=spec, available=True)


def figures_for(result: dict[str, Any], requested: Optional[Iterable[str]] = None) -> list[MLFigure]:
    """The requested figures for a run, each carrying its own availability."""
    task = str(result.get("task") or "regression")
    names = resolve_figures(requested, task) if requested is not None else resolve_figures(
        ["everything"], task
    )
    return [build_figure(result, name) for name in names]


def catalog(task: str) -> list[dict[str, Any]]:
    """The figure vocabulary this task can draw, with its labels."""
    task = str(task or "regression")
    available = resolve_figures(["everything"], task)
    return [
        {"name": name, "title": FIGURE_CATALOG[name]}
        for name in available
    ]


__all__ = [
    "FIGURE_CATALOG",
    "FIGURE_PRESETS",
    "FigureUnavailable",
    "MLFigure",
    "build_figure",
    "catalog",
    "figures_for",
    "resolve_figures",
]
