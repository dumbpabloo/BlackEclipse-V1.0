"""The trading team's deterministic improvement engine.

`health.py` is the pure brain (metrics, verdict, change gate); `tools.py`
exposes it to the Monitor and Manager stages. The team itself is the bundled
`trading_firm` desk preset under `team/presets/`.

Exports are resolved lazily: importing `harness.trading_team.tools` (the agent
tool definition graph) must not eagerly pull in the strategy/apply module and
through it the whole quant engine.
"""

from __future__ import annotations

from typing import Any

_EXPORTS: dict[str, tuple[str, str]] = {
    "ApplyError": (".apply", "ApplyError"),
    "apply_candidate": (".apply", "apply_candidate"),
    "create_candidate": (".apply", "create_candidate"),
    "gate": (".apply", "gate"),
    "broker_outcomes": (".attribution", "broker_outcomes"),
    "outcomes_from_broker_fills": (".attribution", "outcomes_from_broker_fills"),
    "ChangeProposal": (".health", "ChangeProposal"),
    "HealthReport": (".health", "HealthReport"),
    "PerformanceMetrics": (".health", "PerformanceMetrics"),
    "StrategyBaseline": (".health", "StrategyBaseline"),
    "TradeOutcome": (".health", "TradeOutcome"),
    "TradingTeamPolicy": (".health", "TradingTeamPolicy"),
    "change_gate": (".health", "change_gate"),
    "compute_metrics": (".health", "compute_metrics"),
    "evaluate_health": (".health", "evaluate_health"),
    "outcome_from_journal": (".health", "outcome_from_journal"),
    "outcomes_from_journal": (".health", "outcomes_from_journal"),
    "review": (".health", "review"),
}

__all__ = [
    "ApplyError",
    "ChangeProposal",
    "HealthReport",
    "PerformanceMetrics",
    "StrategyBaseline",
    "TradeOutcome",
    "TradingTeamPolicy",
    "apply_candidate",
    "broker_outcomes",
    "change_gate",
    "create_candidate",
    "gate",
    "compute_metrics",
    "evaluate_health",
    "outcome_from_journal",
    "outcomes_from_broker_fills",
    "outcomes_from_journal",
    "review",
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
