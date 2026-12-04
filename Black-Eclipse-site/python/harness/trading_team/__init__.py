"""The trading team's deterministic improvement engine.

`health.py` is the pure brain (metrics, verdict, change gate); `tools.py`
exposes it to the Monitor and Manager stages. The team itself is the bundled
`trading_firm` desk preset under `team/presets/`.
"""

from .apply import ApplyError, apply_candidate, create_candidate, gate
from .attribution import broker_outcomes, outcomes_from_broker_fills
from .health import (
    ChangeProposal,
    HealthReport,
    PerformanceMetrics,
    StrategyBaseline,
    TradeOutcome,
    TradingTeamPolicy,
    change_gate,
    compute_metrics,
    evaluate_health,
    outcome_from_journal,
    outcomes_from_journal,
    review,
)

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
