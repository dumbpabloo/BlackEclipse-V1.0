"""Run Card — canonical, digest-addressable summary of a quant experiment.

Binds an experiment row, its SHA-256 run manifest (`manifest.py`), its dataset
fingerprint, warnings, and a copy-pasteable replay command into one durable
record shared by CLI, API, and UI. Never invents or recomputes metrics.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from .errors import ExperimentNotFound
from .manifest import compare_metrics, manifest_matches

_HEX_DIGEST_RE = re.compile(r"^[0-9a-f]+$")


def build_run_card(
    experiment: dict[str, Any],
    manifest: Optional[dict[str, Any]] = None,
    *,
    artifact: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Build a canonical RunCard dict from stored experiment/manifest records."""
    exp_id = str(experiment.get("id") or "")
    digest = (manifest or {}).get("digest")
    data = (manifest or {}).get("data") or {}
    metrics = experiment.get("metrics") or (artifact or {}).get("metrics") or {}
    warnings = list(experiment.get("warnings") or (artifact or {}).get("warnings") or [])
    replay_cmd = (
        f"python -m harness.cli quant replay --digest {digest}"
        if digest
        else f"python -m harness.cli quant replay --experiment {exp_id}"
    )
    return {
        "schemaVersion": "run-card-1",
        "experimentId": exp_id,
        "kind": experiment.get("kind"),
        "status": experiment.get("status"),
        "strategyId": experiment.get("strategyId"),
        "strategyVersion": experiment.get("strategyVersion"),
        "symbols": data.get("symbols") or experiment.get("symbols") or [],
        "sources": data.get("sources") or {},
        "interval": data.get("interval") or experiment.get("interval"),
        "createdAt": experiment.get("createdAt"),
        "manifestDigest": digest,
        "engineVersion": (manifest or {}).get("engineVersion") or experiment.get("engineVersion"),
        "dataFingerprint": data.get("series") or {},
        "metrics": metrics,
        "warningCount": len(warnings),
        "warnings": warnings,
        "replayCommand": replay_cmd,
    }


def find_experiment_by_digest(store: Any, digest: str) -> dict[str, Any]:
    """Resolve an experimentId from a full or unique-prefix SHA-256 manifest digest."""
    target = str(digest or "").strip().lower()
    if not target:
        raise ExperimentNotFound("manifest digest is required")
    if not _HEX_DIGEST_RE.match(target):
        raise ExperimentNotFound(f"manifest digest must be hexadecimal, got {digest!r}")
    rows = store._db.execute(
        "SELECT experimentId, digest FROM QuantRunManifest WHERE LOWER(digest) LIKE ?",
        (f"{target}%",),
    ).fetchall()
    if not rows:
        raise ExperimentNotFound(f"no experiment found for digest {digest!r}")
    if len(rows) > 1:
        ids = [r["experimentId"] for r in rows]
        raise ExperimentNotFound(
            f"digest prefix {digest!r} is ambiguous across {len(ids)} experiments",
            detail={"experimentIds": ids},
        )
    exp_id = rows[0]["experimentId"]
    return store.get_experiment(exp_id)


def verify_replay_against_manifest(
    expected_manifest: dict[str, Any],
    actual_manifest: dict[str, Any],
    expected_metrics: Optional[dict[str, Any]] = None,
    actual_metrics: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Compare two run manifests and metric maps for replay verification."""
    exact_manifest = manifest_matches(expected_manifest, actual_manifest)
    exp_data = (expected_manifest.get("data") or {}).get("series") or {}
    act_data = (actual_manifest.get("data") or {}).get("series") or {}
    data_drifted = exp_data != act_data
    metric_diff = compare_metrics(expected_metrics or {}, actual_metrics or {})
    return {
        "manifestMatch": exact_manifest,
        "dataDrifted": data_drifted,
        "expectedDigest": expected_manifest.get("digest"),
        "actualDigest": actual_manifest.get("digest"),
        "metricsComparison": metric_diff,
    }


__all__ = [
    "build_run_card",
    "find_experiment_by_digest",
    "verify_replay_against_manifest",
]
