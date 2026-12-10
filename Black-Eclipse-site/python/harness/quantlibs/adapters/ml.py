"""Ad-hoc supervised modelling through scikit-learn/XGBoost/LightGBM/CatBoost.

This is the *research* surface: a caller supplies a feature matrix and a target,
gets one chronological train/test evaluation and optional SHAP attribution.
Nothing is registered in the durable ML Lab; persisted experiments, model cards
and inference artifacts belong to `harness.ml` (which already uses sklearn,
LightGBM, XGBoost and optionally PyTorch).

The split is chronological by construction. A random split is not offered,
because it leaks future information into the training fold.
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import boolean, choice, integer, matrix, number, series
from ..catalog import installed

_FAMILIES = ("ridge", "logistic", "random_forest", "extra_trees", "xgboost",
             "lightgbm", "catboost")


def _module(key: str, capability: str) -> Any:
    module, spec, error = installed(key)
    if module is None:
        raise unavailable(key, capability=capability,
                          group=(spec.group if spec else "machine-learning"),
                          package=(spec.package if spec else key), reason=error or "")
    return module


def _build(family: str, task: str, seed: int, hp: dict[str, Any]) -> Any:
    if family == "ridge":
        _module("sklearn", "Ridge regression")
        from sklearn.linear_model import Ridge  # noqa: PLC0415
        allowed = {k: v for k, v in hp.items() if k in ("alpha", "fit_intercept")}
        return Ridge(**allowed)
    if family == "logistic":
        _module("sklearn", "logistic regression")
        from sklearn.linear_model import LogisticRegression  # noqa: PLC0415
        allowed = {k: v for k, v in hp.items()
                   if k in ("C", "penalty", "fit_intercept", "max_iter")}
        allowed.setdefault("max_iter", 2000)
        return LogisticRegression(random_state=seed, **allowed)
    if family == "random_forest":
        _module("sklearn", "random forest")
        from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor  # noqa: PLC0415
        cls = RandomForestRegressor if task == "regression" else RandomForestClassifier
        allowed = {k: v for k, v in hp.items()
                   if k in ("n_estimators", "max_depth", "min_samples_leaf",
                            "max_features", "min_samples_split")}
        return cls(random_state=seed, n_jobs=1, **allowed)
    if family == "extra_trees":
        _module("sklearn", "extra trees")
        from sklearn.ensemble import ExtraTreesClassifier, ExtraTreesRegressor  # noqa: PLC0415
        cls = ExtraTreesRegressor if task == "regression" else ExtraTreesClassifier
        allowed = {k: v for k, v in hp.items()
                   if k in ("n_estimators", "max_depth", "min_samples_leaf",
                            "max_features")}
        return cls(random_state=seed, n_jobs=1, **allowed)
    if family == "xgboost":
        _module("xgboost", "gradient boosting")
        import xgboost as xgb  # noqa: PLC0415
        cls = xgb.XGBRegressor if task == "regression" else xgb.XGBClassifier
        return cls(random_state=seed, n_jobs=1,
                   eval_metric=("rmse" if task == "regression" else "logloss"), **hp)
    if family == "lightgbm":
        _module("lightgbm", "gradient boosting")
        import lightgbm as lgb  # noqa: PLC0415
        cls = lgb.LGBMRegressor if task == "regression" else lgb.LGBMClassifier
        return cls(random_state=seed, n_jobs=1, verbose=-1, **hp)
    _module("catboost", "gradient boosting")
    from catboost import CatBoostClassifier, CatBoostRegressor  # noqa: PLC0415
    cls = CatBoostRegressor if task == "regression" else CatBoostClassifier
    return cls(random_seed=seed, verbose=False, allow_writing_files=False, **hp)


def _metrics(task: str, y_true: np.ndarray, pred: np.ndarray) -> dict[str, Optional[float]]:
    from sklearn.metrics import (  # noqa: PLC0415
        accuracy_score, f1_score, mean_absolute_error, mean_squared_error,
        precision_score, r2_score, recall_score, roc_auc_score,
    )
    if task == "regression":
        mse = float(mean_squared_error(y_true, pred))
        return {"mse": mse, "rmse": float(np.sqrt(mse)),
                "mae": float(mean_absolute_error(y_true, pred)),
                "r2": float(r2_score(y_true, pred))}
    out: dict[str, Optional[float]] = {
        "accuracy": float(accuracy_score(y_true, pred)),
        "precision": float(precision_score(y_true, pred, average="weighted",
                                           zero_division=0)),
        "recall": float(recall_score(y_true, pred, average="weighted", zero_division=0)),
        "f1": float(f1_score(y_true, pred, average="weighted", zero_division=0)),
    }
    try:
        out["rocAuc"] = float(roc_auc_score(y_true, pred))
    except Exception:  # noqa: BLE001 - not meaningful for multiclass hard labels
        out["rocAuc"] = None
    return out


def _shap(model: Any, X: np.ndarray, feature_names: list[str]) -> Optional[dict[str, Any]]:
    module, _spec, _error = installed("shap")
    if module is None:
        return None
    try:
        sample = X[-min(200, X.shape[0]):]
        try:
            explainer = module.TreeExplainer(model)
            values = explainer.shap_values(sample)
        except Exception:  # noqa: BLE001 - fall back to a model-agnostic explainer
            explainer = module.Explainer(model.predict, sample)
            values = explainer(sample).values
        arr = np.asarray(values)
        if arr.ndim == 3:
            arr = np.mean(np.abs(arr), axis=2)
            mean_abs = arr.mean(axis=0)
        elif arr.ndim == 2:
            mean_abs = np.mean(np.abs(arr), axis=0)
        else:
            mean_abs = np.mean(np.abs(arr), axis=0).ravel()
        if mean_abs.size != len(feature_names):
            return None
        ranked = sorted(zip(feature_names, mean_abs), key=lambda item: -abs(float(item[1])))
        return {"method": type(explainer).__name__,
                "meanAbsAttribution": {str(name): float(value) for name, value in ranked},
                "sampleRows": int(sample.shape[0])}
    except Exception:  # noqa: BLE001 - explainability is optional, never fatal
        return None


def fit(args: dict[str, Any]) -> dict[str, Any]:
    X = matrix(args.get("features"), "features")
    y = series(args.get("target"), "target", minimum=X.shape[0])
    if y.size != X.shape[0]:
        raise invalid("`target` must have one value per feature row",
                      rows=int(X.shape[0]), target=int(y.size))
    if X.shape[0] < 20:
        raise invalid("`features` needs at least 20 rows for a chronological split",
                      rows=int(X.shape[0]))
    task = choice(args.get("task"), "task", ("regression", "classification"),
                  default="regression")
    if task == "classification" and not np.all(np.isclose(y, np.round(y))):
        raise invalid("classification target must contain integer class labels")
    family = choice(args.get("family"), "family", _FAMILIES, default="random_forest")
    test_fraction = number(args.get("testFraction"), "testFraction",
                           minimum=0.1, maximum=0.5, default=0.25)
    seed = integer(args.get("randomSeed"), "randomSeed", minimum=0, default=42)
    hp = args.get("hyperparameters") or {}
    if not isinstance(hp, dict):
        raise invalid("`hyperparameters` must be an object")
    explain = boolean(args.get("explain"), "explain", default=False)
    feature_names = args.get("featureNames")
    if feature_names is None:
        feature_names = [f"feature_{i + 1}" for i in range(X.shape[1])]
    if not isinstance(feature_names, list) or len(feature_names) != X.shape[1]:
        raise invalid("`featureNames` must have one name per feature column",
                      expected=int(X.shape[1]))

    cut = int(round(X.shape[0] * (1.0 - test_fraction)))
    cut = max(10, min(X.shape[0] - 5, cut))
    X_train, X_test = X[:cut], X[cut:]
    y_train, y_test = y[:cut], y[cut:]

    try:
        model = _build(family, task, seed, hp)
        model.fit(X_train, y_train)
        pred = np.asarray(model.predict(X_test), dtype=float)
        metrics = _metrics(task, y_test, pred)
    except QuantLibraryError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise computation(f"{family} fit failed: {type(exc).__name__}: {exc}",
                          family=family) from None

    importance = None
    raw = getattr(model, "feature_importances_", None)
    if raw is not None and np.asarray(raw).size == len(feature_names):
        ranked = sorted(zip(feature_names, np.asarray(raw, dtype=float)),
                        key=lambda item: -abs(float(item[1])))
        importance = {str(name): float(value) for name, value in ranked}
    shap_values = _shap(model, X, feature_names) if explain else None

    return {
        "operation": "fit",
        "family": family,
        "task": task,
        "split": {"trainRows": int(X_train.shape[0]), "testRows": int(X_test.shape[0]),
                  "testFraction": test_fraction, "method": "chronological"},
        "metrics": metrics,
        "featureImportance": importance,
        "shap": shap_values,
        "library": f"{family} (optional wheel)",
        "assumptions": [
            "One chronological train/test split; no shuffling and no look-ahead.",
            "No feature scaling, stationarity test or leakage audit is applied — the "
            "caller must supply point-in-time features.",
            "A test-set score is an estimate with one realisation; it is not a "
            "validated edge.",
            "This ad-hoc model is not persisted. Use the ML Research Lab for durable "
            "experiments and model cards.",
        ],
    }


def run(args: dict[str, Any]) -> dict[str, Any]:
    operation = choice(args.get("operation"), "operation", ("fit",), default="fit")
    if operation == "fit":
        return fit(args)
    raise invalid(f"unsupported operation {operation!r}")


__all__ = ["fit", "run"]
