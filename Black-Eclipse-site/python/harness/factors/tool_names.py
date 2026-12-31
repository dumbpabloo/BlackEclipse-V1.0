"""Canonical factor tool names (lightweight, no numpy import)."""

from __future__ import annotations

FACTOR_TOOLS: tuple[str, ...] = (
    "list_factor_definitions", "inspect_factor_inputs", "create_factor_definition",
    "preview_factor_values", "run_factor_evaluation", "run_quantile_portfolio",
    "analyze_factor_redundancy", "analyze_factor_stability", "compose_alpha_model",
    "compare_factor_experiments", "validate_alpha_experiment",
    "promote_factor_to_strategy", "submit_factor_promotion", "factor_capabilities",
)

__all__ = ["FACTOR_TOOLS"]
