"""Tests for the Phase 0-4 ML, Neural Network, and Quant Bridge improvements."""

from __future__ import annotations

import numpy as np
import pytest

from harness.code.quant_imports import SANDBOX_QUANT_ALLOWLIST, effective_sandbox_allowlist
from harness.ml import adapters, calibration, datasets, ensemble, figures, importance, llm, models, preprocessing, search, sequence, targets, training
from harness.ml.nn.device import detect_device
from harness.quant import ml_signal


def test_scale_false_is_respected_in_supervised_training() -> None:
    rng = np.random.default_rng(7)
    n = 80
    X = rng.normal(loc=100.0, scale=25.0, size=(n, 3))
    y = (X[:, 0] > 100.0).astype(float)
    arrays = {
        "X": X,
        "y": y,
        "labelStart": np.arange(n, dtype=int),
        "labelEnd": np.arange(n, dtype=int),
        "featureNames": ["a", "b", "c"],
        "targetTask": "classification",
    }
    manifest = {"featureNames": ["a", "b", "c"], "target": {"task": "classification", "nClasses": 2}}
    cfg = models.ExperimentConfig(
        model_family="random_forest",
        scale=False,
        split=models.SplitSpec(method="walk_forward", n_splits=3, purge=True),
        seed=42,
    )
    result = training.run_experiment(arrays, manifest, cfg, train_final_model=True)
    assert result["finalModel"]["preprocessing"]["mode"] == "none"


def test_lora_script_parses_epochs_and_checks_datasets() -> None:
    assert "datasets" in llm.REQUIRED
    assert "--epochs" in llm.RUNTIME_SCRIPT
    assert "num_train_epochs=epochs" in llm.RUNTIME_SCRIPT
    assert "-100" in llm.RUNTIME_SCRIPT


def test_triple_barrier_target_produces_three_classes_and_dynamic_label_end() -> None:
    t = 120
    prices = (100.0 * np.exp(np.cumsum(np.random.default_rng(1).normal(0.001, 0.02, size=t))))[:, None]
    spec = models.TargetSpec(kind="triple_barrier", horizon=10, pt_mult=1.5, sl_mult=1.0, vol_window=14)
    out = targets.build_target(prices, spec)
    assert out["task"] == "classification"
    assert out["classLabels"] == ["stop_loss", "vertical", "take_profit"]
    assert np.any(out["labelEnd"] > out["labelStart"])
    finite_y = out["values"][np.isfinite(out["values"])]
    assert set(np.unique(finite_y)).issubset({0.0, 1.0, 2.0})


def test_preprocessor_fit_on_train_imputes_clips_scales_and_encodes_cats() -> None:
    X_tr = np.array([[1.0, 10.0], [2.0, np.nan], [3.0, 30.0], [100.0, 40.0]])
    X_te = np.array([[np.nan, 20.0]])
    cfg = preprocessing.PreprocessConfig(
        impute="median", add_missing_indicators=True, clip_quantiles=(0.1, 0.9), scale="robust"
    )
    pre = preprocessing.TabularPreprocessor(cfg).fit(X_tr, ["x", "y"])
    out_tr = pre.transform(X_tr)
    out_te = pre.transform(X_te)
    assert out_tr.shape == (4, 3)  # column y had missing value -> indicator added
    assert np.all(np.isfinite(out_te))
    restored = preprocessing.TabularPreprocessor.from_dict(pre.to_dict())
    assert np.allclose(restored.transform(X_te), out_te)

    rows_tr = [{"sector": "tech"}, {"sector": "tech"}, {"sector": "bank"}]
    rows_te = [{"sector": "tech"}, {"sector": "unseen_sector"}]
    pre.fit_categorical(rows_tr, ["sector"])
    cat_te, cat_names = pre.transform_categorical(rows_te, ["sector"])
    assert "sector=__other__" in cat_names
    assert cat_te[1, -1] == 1.0


def test_expanded_builtin_features_and_cross_sectional_norm() -> None:
    assert len(datasets.BUILTIN_FEATURES) >= 15
    for key in ("rsi_14", "macd_hist", "bb_z_20", "drawdown_63", "amihud_21", "vol_ratio_5_21"):
        assert key in datasets.BUILTIN_FEATURES
    mat = np.array([[1.0, 10.0], [2.0, 20.0], [3.0, 30.0]])
    ranked = datasets.cross_sectional_normalize(mat, "rank")
    assert np.allclose(ranked[:, 0], [0.0, 0.5, 1.0])


def test_multiclass_temperature_calibration() -> None:
    rng = np.random.default_rng(3)
    logits = rng.normal(scale=3.0, size=(120, 3))
    exp = np.exp(logits - logits.max(axis=1, keepdims=True))
    P = exp / exp.sum(axis=1, keepdims=True)
    y = rng.integers(0, 3, size=120).astype(float)
    state = calibration.fit_temperature_calibration(P, y)
    assert state is not None
    assert state["method"] == "temperature"
    assert state["logLossAfter"] <= state["logLossBefore"] + 1e-6


def test_weighted_ensemble_and_stacking() -> None:
    preds = [[1.0, 2.0, 3.0], [2.0, 3.0, 4.0]]
    out = ensemble.blend("regression", preds, weights=[0.25, 0.75])
    assert np.allclose(out["pred"], [1.75, 2.75, 3.75])
    y = np.array([1.2, 2.1, 3.3, 4.0, 5.1, 6.2, 7.0, 8.1])
    p1 = (y - 0.1).tolist()
    p2 = (y + 0.5).tolist()
    stack = ensemble.fit_stacking_weights("regression", [p1, p2], y)
    assert stack["rule"] == "stacking_ridge"
    assert len(stack["weights"]) == 2


def test_causal_sequence_windows_respect_symbols() -> None:
    X = np.arange(12, dtype=float).reshape(6, 2)
    y = np.arange(6, dtype=float)
    syms = ["A", "A", "A", "B", "B", "B"]
    X_seq, y_seq, idx = sequence.build_causal_windows(X, y, lookback=2, symbols=syms)
    assert X_seq.shape == (4, 2, 2)
    assert idx.tolist() == [1, 2, 4, 5]
    assert y_seq is not None and y_seq.tolist() == [1.0, 2.0, 4.0, 5.0]


def test_new_model_families_and_device_capabilities() -> None:
    caps = {c["family"]: c for c in adapters.model_capabilities()}
    for fam in (
        "lightgbm_ranker", "xgboost_ranker", "torch_mlp", "torch_resnet",
        "torch_gru", "torch_lstm", "torch_tcn", "torch_transformer", "torch_autoencoder",
    ):
        assert fam in caps
    dev = detect_device("auto")
    assert dev["device"] in ("cpu", "cuda", "mps")


def test_optuna_study_and_shap_figure_catalog() -> None:
    assert "shap_summary" in figures.FIGURE_CATALOG
    assert "training_curve" in figures.FIGURE_CATALOG
    # optuna is an optional extra (python/requirements-quant-ml.txt), not in
    # the runtime lock; skip the study path when it is absent.
    pytest.importorskip("optuna", reason="optional ML extra: python/requirements-quant-ml.txt")
    study = search.create_optuna_study(direction="maximize", seed=42)
    trial = study.ask()
    cfg = search.optuna_suggest_config(trial, {"alpha": {"type": "float", "low": 0.01, "high": 10.0, "log": True}})
    assert 0.01 <= cfg["alpha"] <= 10.0


def test_ml_signal_overlap_and_drift_guards() -> None:
    overlap = ml_signal.check_in_sample_overlap("2020-01-01", "2023-12-31", "2023-06-01", "2024-06-01")
    assert overlap["overlaps"] is True
    assert overlap["verdict"] == "IN_SAMPLE_OVERLAP"

    oos = ml_signal.check_in_sample_overlap("2020-01-01", "2023-12-31", "2024-01-01", "2024-12-31")
    assert oos["overlaps"] is False
    assert oos["verdict"] == "OUT_OF_SAMPLE"

    assert ml_signal.map_prediction_to_signal("classification", 1.0, [0.2, 0.8]) == 1.0
    assert ml_signal.map_prediction_to_signal("classification", 0.0, [0.8, 0.2]) == -1.0
    assert ml_signal.map_prediction_to_signal("classification", 1.0, [0.49, 0.51]) == 0.0

    gate = ml_signal.evaluate_live_drift_gate({"verdict": "drift", "features": [{"feature": "vol_21", "psi": 0.42}]})
    assert gate["blocked"] is True
    assert "vol_21" in gate["driftedFeatures"]


def test_sandbox_quant_allowlist_and_opt_in_torch(monkeypatch: pytest.MonkeyPatch) -> None:
    from harness.code import execution, quant_imports

    for lib in ("catboost", "optuna", "shap", "sktime", "tsfresh", "pyod", "cvxpy"):
        assert lib in SANDBOX_QUANT_ALLOWLIST
    monkeypatch.delenv("HARNESS_ML_SANDBOX_TORCH", raising=False)
    assert "torch" not in effective_sandbox_allowlist()
    assert execution.check_imports("import torch") == ["torch"]
    monkeypatch.setenv("HARNESS_ML_SANDBOX_TORCH", "1")
    assert "torch" in effective_sandbox_allowlist()
    assert "safetensors" in effective_sandbox_allowlist()
    assert execution.check_imports("import torch") == []
    assert "torch" in quant_imports.preload_modules("import torch\n")


def test_rankers_fit_and_predict_end_to_end() -> None:
    rng = np.random.default_rng(11)
    X = rng.normal(size=(60, 4))
    y = rng.uniform(0.0, 1.0, size=60)
    for fam in ("lightgbm_ranker", "xgboost_ranker"):
        m = adapters.build_model(fam, "ranking", {"n_estimators": 10}, seed=42)
        m.fit(X[:45], y[:45])
        pred = m.predict(X[45:])
        assert pred.shape == (15,)
        assert np.all(np.isfinite(pred))


def test_balanced_class_weight_and_multiclass_temperature_calibration_end_to_end() -> None:
    try:
        import shap  # noqa: F401, PLC0415
        has_shap = True
    except Exception:  # noqa: BLE001 - optional extra
        has_shap = False
    rng = np.random.default_rng(17)
    n = 150
    X = rng.normal(size=(n, 4))
    y = np.where(X[:, 0] > 0.7, 2.0, np.where(X[:, 0] < -0.7, 0.0, 1.0))
    arrays = {
        "X": X,
        "y": y,
        "labelStart": np.arange(n, dtype=int),
        "labelEnd": np.arange(n, dtype=int),
        "featureNames": ["f0", "f1", "f2", "f3"],
        "targetTask": "classification",
    }
    manifest = {"featureNames": ["f0", "f1", "f2", "f3"], "target": {"task": "classification", "nClasses": 3}}
    cfg = models.ExperimentConfig(
        model_family="lightgbm",
        hyperparameters={"n_estimators": 15},
        class_weight="balanced",
        calibration="temperature",
        compute_shap=True,
        split=models.SplitSpec(method="walk_forward", n_splits=3, purge=True),
        seed=42,
    )
    res = training.run_experiment(arrays, manifest, cfg, train_final_model=True)
    assert res["calibration"] is not None
    assert res["calibration"]["method"] == "temperature"
    assert res["finalCalibratedEvaluation"]["calibration"] == "temperature"
    if has_shap:
        assert res["finalShapSummary"] is not None
        assert res["finalShapSummary"]["method"] == "shap"
    else:
        # The optional `shap` extra is absent: report no attribution honestly
        # instead of fabricating one.
        assert res.get("finalShapSummary") is None


def test_torch_adapters_implement_base_interface() -> None:
    from harness.ml.nn.sequence import TorchAutoencoderAdapter, TorchSequenceAdapter
    from harness.ml.nn.tabular import TorchTabularAdapter

    assert TorchTabularAdapter("torch_mlp", "regression", {}, 42).feature_importances() is None
    assert TorchSequenceAdapter("torch_gru", "regression", {}, 42).feature_importances() is None
    ae = TorchAutoencoderAdapter({}, 42)
    assert ae.feature_importances() is None
    assert ae.predict_proba(np.zeros((2, 3))) is None

