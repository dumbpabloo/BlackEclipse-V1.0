"""Runtime application of a scoped Prompt Lab binding.

The graph owns the system prompt, so it is the only place a system block, full
system prompt or tool-guidance binding can be applied. This module is a small
adapter: no model, no activation, no write. An absent/disabled/unknown binding
returns the byte-identical base prompt.
"""

from __future__ import annotations

import hashlib
import os
from typing import Any, Mapping, Optional

from .binding import apply_prompt_binding


def _enabled(env: Optional[Mapping[str, str]] = None) -> bool:
    values = os.environ if env is None else env
    return str(values.get("HARNESS_PROMPT_BINDINGS", "on")).strip().lower() not in (
        "0", "off", "false", "no",
    )


def in_canary_bucket(
    run_id: str,
    *,
    canary_percent: int = 10,
) -> bool:
    """Deterministic percentage rollout keyed by `run_id` (zero runtime cost)."""
    pct = max(0, min(100, int(canary_percent)))
    if pct <= 0 or not str(run_id or "").strip():
        return False
    if pct >= 100:
        return True
    digest = hashlib.sha256(str(run_id).encode("utf-8")).digest()
    bucket = int.from_bytes(digest[:2], "big") % 100
    return bucket < pct


def should_auto_rollback_binding(
    *,
    canary_error_rate: Optional[float],
    baseline_error_rate: Optional[float],
    samples: int,
    min_samples: int = 10,
    max_regression: float = 0.10,
) -> dict[str, Any]:
    """Decide whether a canary/active L1 binding must auto-rollback.

    Rollback is the ONLY unconditional automatic action: thin samples or
    unmeasured metrics never trigger a rollback or claim a pass.
    """
    if samples < max(1, int(min_samples)):
        return {"rollback": False, "reason": "insufficient_samples", "samples": samples}
    if canary_error_rate is None or baseline_error_rate is None:
        return {"rollback": False, "reason": "unmeasured", "samples": samples}
    delta = float(canary_error_rate) - float(baseline_error_rate)
    if delta > float(max_regression):
        return {
            "rollback": True,
            "reason": "regression_exceeded",
            "delta": round(delta, 4),
            "threshold": float(max_regression),
            "samples": samples,
        }
    return {"rollback": False, "reason": "within_tolerance", "delta": round(delta, 4), "samples": samples}


def apply_runtime_prompt_binding(
    system_prompt: str,
    *,
    store: Any,
    agent_id: str,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    context: Optional[Mapping[str, Any]] = None,
    env: Optional[Mapping[str, str]] = None,
    run_id: str = "",
    canary_percent: int = 10,
) -> str:
    """Apply the most specific active (or bucketed canary) binding, or return base."""
    if not _enabled(env) or store is None:
        return system_prompt
    lookup = dict(context or {})
    lookup.setdefault("agent", str(agent_id or ""))
    if provider or model:
        lookup.setdefault("model_family", f"{provider or ''}/{model or ''}".strip("/"))
    try:
        from .store import PromptLabStore  # noqa: PLC0415

        bindings = PromptLabStore(store, ensure_schema=False).list_bindings()
    except Exception:  # noqa: BLE001 - no table/bad store means the base prompt
        return system_prompt
    allow_canary = bool(
        lookup.get("allow_canary")
        or in_canary_bucket(run_id, canary_percent=canary_percent)
    )
    try:
        return apply_prompt_binding(
            system_prompt, bindings, context=lookup, allow_canary=allow_canary,
        )
    except Exception:  # noqa: BLE001 - a bad binding never breaks a run
        return system_prompt


def auto_rollback_canary_bindings(
    store: Any,
    metrics_by_variant: Mapping[str, Mapping[str, Any]],
    *,
    min_samples: int = 10,
    max_regression: float = 0.10,
) -> list[dict[str, Any]]:
    """Automatically roll back any `canary` binding whose error rate regressed.

    Never promotes or activates a binding; rollback is the only automatic action.
    """
    if store is None or not metrics_by_variant:
        return []
    from .binding import PromptVariantBinding  # noqa: PLC0415
    from .store import PromptLabStore  # noqa: PLC0415

    pl_store = PromptLabStore(store, ensure_schema=False)
    rolled_back: list[dict[str, Any]] = []
    for binding in pl_store.list_bindings():
        if binding.activationState != "canary":
            continue
        metrics = metrics_by_variant.get(binding.variantId)
        if not isinstance(metrics, Mapping):
            continue
        verdict = should_auto_rollback_binding(
            canary_error_rate=metrics.get("canaryErrorRate"),
            baseline_error_rate=metrics.get("baselineErrorRate"),
            samples=int(metrics.get("samples") or 0),
            min_samples=min_samples,
            max_regression=max_regression,
        )
        if not verdict.get("rollback"):
            continue
        pl_store.save_binding(PromptVariantBinding(
            targetId=binding.targetId,
            scope=binding.scope,
            variantId=binding.variantId,
            variantVersion=binding.variantVersion,
            activationState="rolled_back",
            evidenceRunIds=binding.evidenceRunIds,
            rollbackTo=binding.rollbackTo,
            activatedBy="auto-rollback",
            activatedAt=binding.activatedAt,
            target=binding.target,
            variantText=binding.variantText,
        ))
        rolled_back.append({
            "targetId": binding.targetId,
            "scope": binding.scope,
            "variantId": binding.variantId,
            **verdict,
        })
    return rolled_back


__all__ = [
    "apply_runtime_prompt_binding",
    "auto_rollback_canary_bindings",
    "in_canary_bucket",
    "should_auto_rollback_binding",
]
