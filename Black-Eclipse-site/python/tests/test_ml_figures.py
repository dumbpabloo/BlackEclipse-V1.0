"""The ML Figure Kit — computed ML charts from a stored run result.

The figures are built from what the run already stored (out-of-fold
predictions, fold metrics, importance). These tests pin the honesty rules:

  * the right figure for the task, with the engine's own arithmetic;
  * a figure that cannot be computed is UNAVAILABLE with a reason, never an
    empty chart;
  * a metric that is undefined is not drawn as zero;
  * the catalog never offers a classification figure to a regression run.
"""

from __future__ import annotations

import numpy as np
import pytest

from harness.charts.spec import ChartSpec
from harness.ml.figures import (
    FigureUnavailable,
    build_figure,
    catalog,
    figures_for,
    resolve_figures,
)


def _regression_result() -> dict:
    y = np.array([1.0, 2.0, 3.0, 4.0, 5.0, 6.0])
    pred = np.array([1.1, 2.2, 2.8, 4.3, 4.7, 6.4])
    return {
        "task": "regression",
        "oos": {"y": y.tolist(), "pred": pred.tolist(), "proba": [None] * len(y)},
        "folds": [
            {"index": 0, "status": "ok", "metrics": {"r2": 0.91, "rmse": 0.3}},
            {"index": 1, "status": "ok", "metrics": {"r2": 0.84, "rmse": 0.4}},
            {"index": 2, "status": "skipped", "metrics": {}},
        ],
        "pooledMetrics": {"r2": 0.87},
        "finalPermutationImportance": {
            "method": "permutation",
            "features": {
                "ret_1": {"mean": 0.12, "std": 0.02},
                "vol_21": {"mean": 0.03, "std": 0.01},
            },
        },
    }


def _classification_result() -> dict:
    y = np.array([0, 0, 1, 1, 0, 1, 1, 0])
    pred = np.array([0, 1, 1, 1, 0, 0, 1, 0])
    proba = [[0.8, 0.2], [0.6, 0.4], [0.3, 0.7], [0.2, 0.8],
             [0.9, 0.1], [0.55, 0.45], [0.4, 0.6], [0.7, 0.3]]
    return {
        "task": "classification",
        "classLabels": ["loss", "gain"],
        "oos": {"y": y.tolist(), "pred": pred.tolist(), "proba": proba},
        "folds": [
            {"index": 0, "status": "ok", "metrics": {"accuracy": 0.7}},
            {"index": 1, "status": "ok", "metrics": {"accuracy": 0.8}},
        ],
        "pooledMetrics": {
            "accuracy": 0.75,
            "confusionMatrix": [[3, 1], [1, 3]],
            "rocAuc": 0.8,
        },
        "finalFeatureImportance": {"ret_1": 0.2, "ret_5": 0.1},
    }


def _marks(spec: dict) -> list[dict]:
    return spec["panels"][0]["marks"]


# ── regression ───────────────────────────────────────────────────────────────


def test_predicted_vs_actual_draws_the_points_the_fit_and_the_identity_line():
    figure = build_figure(_regression_result(), "predicted_vs_actual")
    assert figure.available
    marks = _marks(figure.spec)
    assert [mark["type"] for mark in marks] == ["regression", "line"]
    assert marks[1]["name"] == "Perfect prediction"
    assert marks[0]["x"] and marks[0]["y"]


def test_residuals_are_actual_minus_predicted_with_a_zero_line():
    figure = build_figure(_regression_result(), "residuals")
    marks = _marks(figure.spec)
    assert marks[0]["type"] == "scatter"
    assert marks[1]["type"] == "rule"
    assert marks[1]["y"] == [0.0]
    # 1.0 - 1.1 = -0.1 (the sign matters: a residual is not an error magnitude)
    assert marks[0]["y"][0] == pytest.approx(-0.1)


def test_fold_metrics_skip_a_skipped_fold_and_keep_the_mean():
    figure = build_figure(_regression_result(), "fold_metrics")
    marks = _marks(figure.spec)
    assert marks[0]["type"] == "bar"
    assert len(marks[0]["y"]) == 2
    assert marks[0]["y"] == pytest.approx([0.91, 0.84])
    assert marks[1]["y"] == [pytest.approx(0.875)]


def test_feature_importance_prefers_the_measured_permutation_block():
    figure = build_figure(_regression_result(), "feature_importance")
    marks = _marks(figure.spec)
    assert marks[0]["x"][0] == "ret_1"
    assert marks[0]["y"][0] == pytest.approx(0.12)


# ── classification ───────────────────────────────────────────────────────────


def test_confusion_matrix_is_a_heatmap_with_label_axes():
    figure = build_figure(_classification_result(), "confusion_matrix")
    mark = _marks(figure.spec)[0]
    assert mark["type"] == "heatmap"
    assert mark["matrix"] == [[3.0, 1.0], [1.0, 3.0]]
    assert mark["rowLabels"] == ["loss", "gain"]
    assert mark["colLabels"] == ["loss", "gain"]


def test_roc_is_drawn_with_its_auc_and_the_chance_line():
    figure = build_figure(_classification_result(), "roc")
    marks = _marks(figure.spec)
    assert marks[0]["type"] == "line"
    assert marks[0]["x"][0] == 0.0 and marks[0]["x"][-1] == 1.0
    assert figure.spec["panels"][0]["title"].startswith("ROC")


def test_calibration_needs_more_than_one_bin():
    figure = build_figure(_classification_result(), "calibration")
    assert figure.available
    assert _marks(figure.spec)[0]["type"] == "line"


# ── honesty ──────────────────────────────────────────────────────────────────


def test_a_task_specific_figure_is_unavailable_with_a_reason():
    figure = build_figure(_regression_result(), "roc")
    assert figure.available is False
    assert figure.spec is None
    assert "classification" in figure.reason or "binary" in figure.reason


def test_no_predictions_is_unavailable_not_an_empty_chart():
    figure = build_figure({"task": "regression", "oos": {"y": [], "pred": []}}, "residuals")
    assert figure.available is False
    assert "predictions" in figure.reason


def test_a_single_point_cannot_be_plotted():
    figure = build_figure(
        {"task": "regression", "oos": {"y": [1.0], "pred": [1.0]}},
        "predicted_vs_actual",
    )
    assert figure.available is False


def test_a_constant_target_is_not_drawn_as_a_curve():
    result = {
        "task": "classification",
        "oos": {"y": [1, 1, 1, 1], "pred": [1, 1, 1, 1], "proba": [[0, 1]] * 4},
    }
    figure = build_figure(result, "roc")
    assert figure.available is False
    assert "one class" in figure.reason


def test_an_unknown_figure_is_named_not_silently_dropped():
    figure = build_figure(_regression_result(), "quantum_plot")
    assert figure.available is False
    assert "not a figure" in figure.reason
    assert "predicted_vs_actual" in figure.reason


def test_the_names_a_model_reaches_for_are_aliases():
    assert build_figure(_classification_result(), "roc_curve").name == "roc"
    assert build_figure(_classification_result(), "calibration_curve").name == "calibration"
    names = [figure.name for figure in figures_for(_classification_result(), ["roc_curve"])]
    assert names == ["roc"]
    assert build_figure(_classification_result(), "roc_curve").available is True


def test_the_catalog_never_offers_a_classification_figure_to_regression():
    names = [entry["name"] for entry in catalog("regression")]
    assert "predicted_vs_actual" in names
    assert "roc" not in names
    assert "confusion_matrix" not in names


def test_presets_expand_in_a_stable_order():
    names = resolve_figures(["core"], "regression")
    assert names == ["predicted_vs_actual", "residuals", "fold_metrics", "feature_importance"]


class _FakeStore:
    def __init__(self, run: dict) -> None:
        self.run = run

    def get_run_result(self, run_id: str):
        return self.run if run_id == "r1" else None


def test_the_service_builds_the_gallery_from_the_stored_run():
    from harness.ml import service as S

    previous = S.get_ml_store()
    S.set_ml_store(_FakeStore({"result": _regression_result()}))
    try:
        gallery = S.run_figures("r1")
        assert gallery["task"] == "regression"
        assert any(entry["name"] == "predicted_vs_actual" for entry in gallery["catalog"])
        assert any(figure["available"] for figure in gallery["figures"])
        one = S.run_figure("r1", "residuals")
        assert one["figure"]["available"] is True
        assert one["figure"]["spec"]["panels"][0]["marks"][0]["type"] == "scatter"
    finally:
        S.set_ml_store(previous)


def test_the_service_refuses_an_unavailable_figure_by_name():
    from harness.ml import service as S

    previous = S.get_ml_store()
    S.set_ml_store(_FakeStore({"result": _regression_result()}))
    try:
        with pytest.raises(Exception) as exc:
            S.run_figure("r1", "roc")
        assert getattr(exc.value, "code", "") == "FIGURE_UNAVAILABLE"
    finally:
        S.set_ml_store(previous)


def test_the_service_refuses_an_unknown_run():
    from harness.ml import service as S

    previous = S.get_ml_store()
    S.set_ml_store(_FakeStore({"result": _regression_result()}))
    try:
        with pytest.raises(Exception):
            S.run_figures("nope")
    finally:
        S.set_ml_store(previous)


def test_the_agent_tool_lists_figures_without_dumping_their_points():
    import asyncio

    from harness.ml import service as S
    from harness.ml.tools import ml_experiment_figures

    previous = S.get_ml_store()
    S.set_ml_store(_FakeStore({"result": _regression_result()}))
    try:
        text, data = asyncio.run(ml_experiment_figures({"runId": "r1"}, None))
        assert data["status"] == "ok"
        assert data["runId"] == "r1"
        # The gallery carries names/availability, never the spec's point arrays.
        assert all("spec" not in figure for figure in data["figures"])
        assert any(figure["available"] for figure in data["figures"])
        assert "ml" in data["hint"]
        assert "ready" in text
    finally:
        S.set_ml_store(previous)


def test_every_built_figure_is_a_valid_chart_spec():
    for figure in figures_for(_regression_result()):
        if not figure.available:
            continue
        # Re-validate the wire shape: a figure the contract refuses is a bug.
        ChartSpec(**figure.spec)
        assert figure.spec["source"].startswith("Eclipse ML engine")
