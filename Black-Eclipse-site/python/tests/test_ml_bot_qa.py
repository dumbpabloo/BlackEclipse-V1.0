"""Senior-quant QA for the ML Research Lab used alongside bot trading.

Focus: quality gates actually block training, inference validates its feature
schema honestly, artifact tampering is refused, and calibration/drift stay
measurable. Synthetic data only; never presented as market research.
"""

from __future__ import annotations

import asyncio

import numpy as np
import pytest

from harness.ml import service as S
from harness.ml.models import MLError
from harness.ml.store import MLStore
from harness.persistence import AgentMemoryStore


@pytest.fixture()
def env(tmp_path):
    aml = AgentMemoryStore(str(tmp_path / "am.db"))
    ml = MLStore(aml, artifact_root=str(tmp_path / "art"))
    S.set_ml_store(ml)
    try:
        yield ml
    finally:
        S.set_ml_store(None)


def _classification_rows(n=200, seed=5):
    rng = np.random.default_rng(seed)
    rows = []
    for i in range(n):
        a = float(rng.normal())
        b = float(rng.normal())
        label = "up" if (a - 0.4 * b) > 0 else "down"
        rows.append({"date": f"2024-{i:05d}", "a": a, "b": b, "label": label})
    return rows


def _build_classification(env, rows=None, name="qa_ml"):
    built = asyncio.run(S.build_dataset_version(None, {
        "name": name, "source": "records", "records": rows or _classification_rows(),
        "featureNames": ["a", "b"],
        "target": {"kind": "column", "column": "label", "task": "classification"},
    }, name=name))
    return built["datasetId"], built["version"]


def test_critical_quality_findings_block_an_experiment(env):
    """Quality docstring: critical findings block an experiment, not just warn."""
    rows = _classification_rows(80)
    for i, row in enumerate(rows):
        row["ret"] = None if i % 5 else float(i) / 100.0  # 80% missing labels
    built = asyncio.run(S.build_dataset_version(None, {
        "name": "lowcoverage", "source": "records", "records": rows,
        "featureNames": ["a", "b"],
        "target": {"kind": "column", "column": "ret", "task": "regression"},
    }, name="lowcoverage"))
    assert built["quality"]["ok"] is False
    assert any(f["code"] == "LOW_COVERAGE" for f in built["quality"]["findings"])
    with pytest.raises(MLError) as exc:
        asyncio.run(S.execute_experiment({
            "datasetId": built["datasetId"], "datasetVersion": built["version"],
            "modelFamily": "ridge", "split": {"method": "walk_forward", "nSplits": 2},
            "seed": 1,
        }, owner="qa"))
    assert exc.value.code in ("DATA_QUALITY_BLOCKED", "QUALITY_BLOCKED"), exc.value


def test_inference_refuses_wrong_feature_count_with_typed_error(env):
    dataset_id, version = _build_classification(env)
    run = asyncio.run(S.execute_experiment({
        "datasetId": dataset_id, "datasetVersion": version,
        "modelFamily": "logistic", "split": {"method": "walk_forward", "nSplits": 3},
        "seed": 3, "registerModel": True, "name": "qa-logit",
    }))
    model_id = run["registered"]["modelId"]
    # Correct width works.
    ok = S.predict_with_model(model_id, [[0.5, -0.2], [-0.1, 0.3]])
    assert len(ok["pred"]) == 2
    # Wrong width must be a named INVALID_INPUT, not a raw numpy matmul crash.
    with pytest.raises(MLError) as exc:
        S.predict_with_model(model_id, [[0.5]])
    assert exc.value.code == "INVALID_INPUT"
    assert "2" in str(exc.value)


def test_artifact_tampering_is_refused_at_inference(env):
    dataset_id, version = _build_classification(env)
    run = asyncio.run(S.execute_experiment({
        "datasetId": dataset_id, "datasetVersion": version,
        "modelFamily": "logistic", "split": {"method": "walk_forward", "nSplits": 3},
        "seed": 4, "registerModel": True, "name": "qa-tamper",
    }))
    model_id = run["registered"]["modelId"]
    reg = run["registered"]
    assert S.verify_model_artifact(model_id, reg["version"])["ok"] is True
    mv = env.get_model_version(model_id, reg["version"])
    artifact = env.get_artifact(mv["stateArtifactId"])
    row = env._db.execute(
        "SELECT path FROM MLArtifact WHERE id=?", (artifact["id"],),
    ).fetchone()
    with open(row["path"], "wb") as fh:
        fh.write(b"tampered model artifact")
    assert S.verify_model_artifact(model_id, reg["version"])["ok"] is False
    with pytest.raises(MLError) as exc:
        S.predict_with_model(model_id, [[0.5, -0.2]])
    assert exc.value.code == "REPRODUCIBILITY_MISMATCH"


def test_calibrated_model_probabilities_stay_calibrated_and_bounded(env):
    dataset_id, version = _build_classification(env)
    run = asyncio.run(S.execute_experiment({
        "datasetId": dataset_id, "datasetVersion": version,
        "modelFamily": "logistic", "split": {"method": "walk_forward", "nSplits": 3},
        "seed": 9, "calibration": "platt", "registerModel": True, "name": "qa-cal",
    }))
    model_id = run["registered"]["modelId"]
    out = S.predict_with_model(model_id, [[2.0, 0.0], [-2.0, 0.0], [0.0, 0.0]])
    assert out["calibration"] == "platt"
    probs = np.asarray(out["proba"])
    assert probs.shape == (3, 2)
    assert np.all(probs >= 0.0) and np.all(probs <= 1.0)
    assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-6)
    assert out["classLabels"] == ["down", "up"]