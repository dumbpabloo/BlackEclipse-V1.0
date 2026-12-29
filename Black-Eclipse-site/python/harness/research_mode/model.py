"""Contracts and validation for native autonomous Research Mode.

Research Mode is a thin durable state machine around the ONE agent runtime:
work and reviewer turns are ordinary TaskScheduler runs; experiment evidence
stays in `Experiment*` tables; no second loop/store/queue exists.
"""

from __future__ import annotations

from typing import Any

RESEARCH_STATUSES = ("active", "paused", "stopped", "completed", "blocked")
RESEARCH_PHASES = ("idle", "work", "reviewing", "waiting")

TURN_STATUSES = ("queued", "running", "completed", "failed", "cancelled", "skipped")

WORK = "work"
REVIEW = "review"

TREE_STRATEGIES = ("latest", "round_robin", "sota_weighted", "puct_mcts")

BUDGET_DEFAULTS = {
    "maxWorkTurns": 12,
    "maxReviews": 24,
    "maxWallMinutes": 120,
    "maxQuietWakes": 3,
    "maxTokens": 0,
    "maxCostUsd": 0,
    "maxExperimentRuns": 0,
    "perTurnMaxSteps": 24,
    "reviewMaxSteps": 8,
    "autonomy": "edit_verify",
    "maxInnerLoops": 4,
    "maxParallelTraces": 1,
    "treeStrategy": "latest",
    "cPuct": 1.0,
    "quantCoOpt": False,
}

_BUDGET_BOUNDS = {
    "maxWorkTurns": (1, 100),
    "maxReviews": (1, 100),
    "maxWallMinutes": (1, 10_080),
    "maxQuietWakes": (1, 20),
    "maxTokens": (0, 50_000_000),
    "maxCostUsd": (0, 1_000_000),
    "maxExperimentRuns": (0, 1000),
    "perTurnMaxSteps": (1, 120),
    "reviewMaxSteps": (1, 30),
    "maxInnerLoops": (1, 8),
    "maxParallelTraces": (1, 4),
    "cPuct": (0.1, 10.0),
}

_BUDGET_KEYS = frozenset(BUDGET_DEFAULTS)

#: Reviewer read-only surface. Enforced as a remove-only `RunRequest.allowedTools`
#: intersection together with plan_only autonomy; the brief text is advisory only.
REVIEW_ALLOWED_TOOLS: tuple[str, ...] = (
    "experiment_get",
    "experiment_tree",
    "experiment_metrics",
    "experiment_view_get",
    "experiment_memory_search",
    "run_inspect",
    "read_file",
    "list_directory",
    "search_files",
    "search_text",
    "find_files",
    "artifact_list",
    "artifact_get",
    "memory_search_native",
)


class ResearchError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def normalize_budget(raw: Any = None) -> dict[str, Any]:
    """Freeze a bounded research budget; unknown keys and out-of-range values fail closed."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ResearchError("RESEARCH_BUDGET_INVALID", "budget must be an object")
    unknown = sorted(set(raw) - _BUDGET_KEYS)
    if unknown:
        raise ResearchError(
            "RESEARCH_BUDGET_UNKNOWN_KEY",
            f"unknown budget key(s): {', '.join(unknown)}",
        )
    budget: dict[str, Any] = dict(BUDGET_DEFAULTS)
    for key, value in raw.items():
        if key == "autonomy":
            if value not in ("plan_only", "edit_verify"):
                raise ResearchError(
                    "RESEARCH_BUDGET_AUTONOMY_INVALID",
                    "research budget autonomy must be plan_only or edit_verify",
                )
            budget[key] = value
            continue
        if key == "treeStrategy":
            if value not in TREE_STRATEGIES:
                raise ResearchError(
                    "RESEARCH_BUDGET_TREE_STRATEGY_INVALID",
                    f"treeStrategy must be one of {', '.join(TREE_STRATEGIES)}",
                )
            budget[key] = value
            continue
        if key == "quantCoOpt":
            if not isinstance(value, bool):
                raise ResearchError(
                    "RESEARCH_BUDGET_INVALID",
                    "budget 'quantCoOpt' must be a boolean",
                )
            budget[key] = value
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ResearchError(
                "RESEARCH_BUDGET_INVALID",
                f"budget {key!r} must be a number",
            )
        low, high = _BUDGET_BOUNDS[key]
        if key in ("maxCostUsd", "cPuct"):
            number = float(value)
        else:
            if int(value) != value:
                raise ResearchError(
                    "RESEARCH_BUDGET_INVALID",
                    f"budget {key!r} must be an integer",
                )
            number = int(value)
        if number < low or number > high:
            raise ResearchError(
                "RESEARCH_BUDGET_OUT_OF_RANGE",
                f"budget {key!r} must be between {low} and {high}",
            )
        budget[key] = number
    return budget


def clean_goal(goal: str) -> str:
    text = " ".join(str(goal or "").split())
    if not text:
        raise ResearchError("RESEARCH_GOAL_REQUIRED", "a research goal is required")
    if len(text) > 500:
        raise ResearchError("RESEARCH_GOAL_TOO_LONG", "goal must be at most 500 characters")
    return text


def model_snapshot(model: Any) -> dict[str, Any]:
    """Bounded provider/model snapshot; never credentials."""
    if model is None:
        return {}
    if isinstance(model, dict):
        provider = str(model.get("provider") or "").strip()[:80]
        name = str(model.get("model") or "").strip()[:200]
        base_url = str(model.get("baseUrl") or model.get("base_url") or "").strip()[:500]
    else:
        provider = str(getattr(model, "provider", "") or "").strip()[:80]
        name = str(getattr(model, "model", "") or "").strip()[:200]
        base_url = str(getattr(model, "base_url", "") or getattr(model, "baseUrl", "") or "").strip()[:500]
    out: dict[str, Any] = {}
    if provider:
        out["provider"] = provider
    if name:
        out["model"] = name
    if base_url:
        out["baseUrl"] = base_url
    return out


__all__ = [
    "BUDGET_DEFAULTS",
    "REVIEW",
    "REVIEW_ALLOWED_TOOLS",
    "RESEARCH_PHASES",
    "RESEARCH_STATUSES",
    "ResearchError",
    "TURN_STATUSES",
    "WORK",
    "clean_goal",
    "model_snapshot",
    "normalize_budget",
]
