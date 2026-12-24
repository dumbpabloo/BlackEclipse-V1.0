"""Options Lab: saved multi-leg strategies, payoff grids, comparison, IV surface."""

from .analytics import (
    OptionsLabError,
    analyze_strategy,
    compare_strategies,
    payoff_iv_grid,
    surface_view,
    validate_legs,
)
from .store import OptionsLabStore

__all__ = [
    "OptionsLabError", "OptionsLabStore", "analyze_strategy",
    "compare_strategies", "payoff_iv_grid", "surface_view", "validate_legs",
]
