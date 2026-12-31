"""Native autonomous Research Mode on Eclipse's ONE runtime (opt-in).

Exports resolve lazily so importing `research_mode.model` (or a router's error
type) does not pull in the bandit's numpy or the full service graph at boot.
"""

from __future__ import annotations

from typing import Any

_EXPORTS: dict[str, tuple[str, str]] = {
    "BANDIT_ARMS": (".arm_selector", "BANDIT_ARMS"),
    "QuantArmBandit": (".arm_selector", "QuantArmBandit"),
    "compute_reward": (".arm_selector", "compute_reward"),
    "extract_context_vector": (".arm_selector", "extract_context_vector"),
    "RESEARCH_APPROVAL_KIND": (".authorizers", "RESEARCH_APPROVAL_KIND"),
    "make_research_authorizer": (".authorizers", "make_research_authorizer"),
    "install_research_layer": (".bootstrap", "install_research_layer"),
    "research_for": (".bootstrap", "research_for"),
    "REVIEW": (".model", "REVIEW"),
    "REVIEW_ALLOWED_TOOLS": (".model", "REVIEW_ALLOWED_TOOLS"),
    "TREE_STRATEGIES": (".model", "TREE_STRATEGIES"),
    "WORK": (".model", "WORK"),
    "ResearchError": (".model", "ResearchError"),
    "model_snapshot": (".model", "model_snapshot"),
    "normalize_budget": (".model", "normalize_budget"),
    "GRANT_TOOLS": (".service", "GRANT_TOOLS"),
    "ResearchService": (".service", "ResearchService"),
    "register_research_tools": (".tools", "register_research_tools"),
}

__all__ = [
    "BANDIT_ARMS",
    "GRANT_TOOLS",
    "QuantArmBandit",
    "RESEARCH_APPROVAL_KIND",
    "REVIEW",
    "REVIEW_ALLOWED_TOOLS",
    "ResearchError",
    "ResearchService",
    "TREE_STRATEGIES",
    "WORK",
    "compute_reward",
    "extract_context_vector",
    "install_research_layer",
    "make_research_authorizer",
    "model_snapshot",
    "normalize_budget",
    "register_research_tools",
    "research_for",
]


def __getattr__(name: str) -> Any:
    target = _EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    import importlib  # noqa: PLC0415

    module_name, attribute = target
    module = importlib.import_module(module_name, __name__)
    value = getattr(module, attribute)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted({*globals(), *__all__})
