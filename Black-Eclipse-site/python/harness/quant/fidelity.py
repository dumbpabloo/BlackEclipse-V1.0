"""Deterministic strategy fidelity contract: Baseline lock, Challenger diff, and drift detection.

Prevents silent strategy drift during the Ask → Research → Test → Break →
Improve → Output cycle:

  * `baselineContentHash` pins the user's exact strategy (`v0`).
  * `fidelityMode="exact"` (or `locked=True`) blocks in-place mutation via
    `update_strategy` and directs improvements to a separate Challenger clone.
  * `merge_preserved_metadata` ensures `originRequest` and provenance fields are
    never silently wiped when a strategy is updated.
  * `spec_diff` computes a deterministic field-level diff across material
    strategy sections (`universe`, `timeframes`, `indicators`, `rules`, `risk`,
    `position_sizing`, `execution`, `asset_class`).
  * `evaluate_fidelity` stamps every backtest result with an honest verdict:
    `EXACT`, `CHALLENGER_DIFF`, `FIDELITY_DRIFT`, or `UNCONSTRAINED`.
"""

from __future__ import annotations

from typing import Any, Optional

import hashlib
import json

from .errors import QuantError

FIDELITY_MODES = ("exact", "exact_plus_challenger", "explore")

PRESERVED_PROVENANCE_KEYS = (
    "originRequest",
    "baselineContentHash",
    "fidelityMode",
    "locked",
    "parentStrategyId",
    "parentVersion",
    "parentContentHash",
    "origin",
)

_MATERIAL_SECTIONS = (
    "asset_class",
    "universe",
    "timeframes",
    "indicators",
    "rules",
    "risk",
    "position_sizing",
    "execution",
)


def material_content_hash(spec: Any) -> str:
    """Deterministic SHA-256 over the material trading sections of a strategy.

    Excludes `id`, `name`, `description`, `version`, and `metadata` so storing
    provenance or cloning a baseline without changing rules preserves the exact
    same hash, while any rule/parameter/cost/risk change alters it.
    """
    raw = spec.to_dict() if hasattr(spec, "to_dict") else (dict(spec) if isinstance(spec, dict) else {})
    payload = {section: raw.get(section) for section in _MATERIAL_SECTIONS}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def normalize_fidelity_mode(raw: Any, *, default: Optional[str] = None) -> Optional[str]:
    """Validate `fidelityMode`; unknown non-empty values fail closed."""
    if raw is None or str(raw).strip() == "":
        return default
    mode = str(raw).strip().lower()
    if mode not in FIDELITY_MODES:
        raise QuantError(
            f"unknown fidelityMode {raw!r}; allowed: {', '.join(FIDELITY_MODES)}",
            code="INVALID_FIDELITY_MODE",
        )
    return mode


def is_strategy_locked(meta: Optional[dict[str, Any]]) -> bool:
    """True when a strategy's metadata forbids in-place mutation."""
    if not isinstance(meta, dict):
        return False
    if meta.get("locked") is True:
        return True
    return str(meta.get("fidelityMode") or "").strip().lower() == "exact"


_IMMUTABLE_PROVENANCE_KEYS = (
    "originRequest",
    "baselineContentHash",
    "parentStrategyId",
    "parentVersion",
    "parentContentHash",
    "origin",
)


def merge_preserved_metadata(
    previous_meta: Optional[dict[str, Any]],
    updates_meta: Optional[dict[str, Any]],
    *,
    unlock: bool = False,
) -> dict[str, Any]:
    """Merge strategy metadata without wiping or forging system provenance keys."""
    prev = dict(previous_meta) if isinstance(previous_meta, dict) else {}
    merged = dict(prev)
    if isinstance(updates_meta, dict):
        for k, v in updates_meta.items():
            if k in _IMMUTABLE_PROVENANCE_KEYS:
                continue
            merged[k] = v
    for key in PRESERVED_PROVENANCE_KEYS:
        if key in prev and (key not in merged or merged[key] in (None, "")):
            merged[key] = prev[key]
    if unlock:
        merged["locked"] = False
        if str(merged.get("fidelityMode") or "").strip().lower() == "exact":
            merged["fidelityMode"] = "exact_plus_challenger"
    return merged


def _diff_walk(
    before: Any,
    after: Any,
    path: str,
    out: list[dict[str, Any]],
    *,
    limit: int = 64,
) -> None:
    if len(out) >= limit or before == after:
        return
    if isinstance(before, dict) and isinstance(after, dict):
        for key in sorted(set(before) | set(after)):
            if len(out) >= limit:
                return
            child_path = f"{path}.{key}" if path else str(key)
            if key not in before:
                out.append({"path": child_path, "kind": "added", "before": None, "after": after[key]})
            elif key not in after:
                out.append({"path": child_path, "kind": "removed", "before": before[key], "after": None})
            else:
                _diff_walk(before[key], after[key], child_path, out, limit=limit)
        return
    if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        for idx, (b_item, a_item) in enumerate(zip(before, after)):
            if len(out) >= limit:
                return
            _diff_walk(b_item, a_item, f"{path}[{idx}]", out, limit=limit)
        return
    out.append({"path": path, "kind": "changed", "before": before, "after": after})


def spec_diff(
    baseline_spec: Optional[dict[str, Any]],
    candidate_spec: Optional[dict[str, Any]],
    *,
    limit: int = 64,
) -> list[dict[str, Any]]:
    """Deterministic field-level diff across material strategy sections."""
    if not isinstance(baseline_spec, dict) or not isinstance(candidate_spec, dict):
        return []
    changes: list[dict[str, Any]] = []
    for section in _MATERIAL_SECTIONS:
        if len(changes) >= limit:
            break
        _diff_walk(baseline_spec.get(section), candidate_spec.get(section), section, changes, limit=limit)
    return changes


def evaluate_fidelity(
    spec: Any,
    *,
    baseline_spec: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Compare an executed strategy against its locked baseline or parent hash."""
    executed_hash = material_content_hash(spec)
    meta = getattr(spec, "metadata", None)
    meta = meta if isinstance(meta, dict) else {}
    mode = meta.get("fidelityMode")
    locked = is_strategy_locked(meta)
    origin = meta.get("origin")
    baseline_hash = meta.get("baselineContentHash")
    parent_hash = meta.get("parentContentHash")
    parent_id = meta.get("parentStrategyId")
    parent_version = meta.get("parentVersion")

    reference_hash = parent_hash or baseline_hash
    spec_dict = spec.to_dict() if hasattr(spec, "to_dict") else (spec if isinstance(spec, dict) else None)
    diff = spec_diff(baseline_spec, spec_dict) if baseline_spec and reference_hash and executed_hash != reference_hash else []

    if origin == "challenger" or parent_hash:
        status = "EXACT" if executed_hash == reference_hash else "CHALLENGER_DIFF"
    elif baseline_hash:
        status = "EXACT" if executed_hash == baseline_hash else "FIDELITY_DRIFT"
    else:
        status = "UNCONSTRAINED"

    return {
        "status": status,
        "mode": mode,
        "locked": locked,
        "origin": origin,
        "baselineContentHash": baseline_hash,
        "executedContentHash": executed_hash,
        "parentStrategyId": parent_id,
        "parentVersion": parent_version,
        "parentContentHash": parent_hash,
        "diff": diff,
        "diffCount": len(diff),
    }


__all__ = [
    "FIDELITY_MODES",
    "PRESERVED_PROVENANCE_KEYS",
    "evaluate_fidelity",
    "is_strategy_locked",
    "material_content_hash",
    "merge_preserved_metadata",
    "normalize_fidelity_mode",
    "spec_diff",
]
