"""Canonical stats tool names (lightweight, no numpy import)."""

from __future__ import annotations

STATS_TOOLS: tuple[str, ...] = (
    "calculate_returns", "calculate_volatility", "calculate_correlation",
    "calculate_beta", "calculate_drawdown", "calculate_stationarity",
    "calculate_cointegration", "calculate_autocorrelation", "calculate_regression",
    "calculate_regime", "build_features", "detect_outliers", "analyze_lead_lag",
    "calculate_information_coefficient",
    "stats_capabilities", "run_statistical_analysis", "submit_statistical_analysis",
    "stats_analysis_status", "stats_cancel_analysis", "stats_list_analyses",
    "stats_get_analysis", "validate_formula", "execute_formula",
    "stats_save_feature", "stats_list_features", "stats_get_feature",
    "stats_version_feature", "stats_rollback_feature", "stats_validate_feature",
    "stats_preview_feature", "stats_feature_dependencies",
)

__all__ = ["STATS_TOOLS"]
