"""Canonical quant tool names (lightweight, importable without the engine).

`agents.py` needs the allowlist at import time; `quant/tools.py` owns the
registrations and re-exports this same tuple (`test_quant_*` asserts parity).
Keeping the literal here avoids importing numpy/pandas/copilot machinery just
to build an agent preset.
"""

from __future__ import annotations

QUANT_TOOLS: tuple[str, ...] = (
    "create_strategy", "load_strategy", "update_strategy", "validate_strategy",
    "review_strategy_intent",
    "clone_strategy", "version_strategy", "list_strategies", "archive_strategy",
    "archive_strategies", "resolve_strategy",
    "compile_strategy_graph", "validate_strategy_graph", "list_strategy_nodes",
    "export_strategy", "import_strategy", "diff_strategy_versions", "run_python_strategy",
    "run_backtest", "run_portfolio_backtest", "calculate_metrics", "inspect_trades",
    "inspect_positions", "plot_equity_curve", "plot_drawdown", "render_quant_figures",
    "compare_experiments",
    "list_experiments", "export_backtest", "quant_capabilities",
    "optimize_parameters", "run_walk_forward", "run_monte_carlo",
    "run_sensitivity_analysis", "run_robustness_analysis",
    "calculate_signals",
    "create_research_plan", "generate_strategy_report", "generate_entry_exit_rules",
    "configure_position_sizing", "configure_stops_and_targets", "get_experiment_status",
    "cancel_experiment", "calculate_performance_metrics", "analyze_trade_log",
    "compare_strategies", "run_parameter_sweep", "analyze_against_benchmark",
    "inspect_python_strategy",
    "request_strategy_approval", "decide_strategy_approval", "list_strategy_approvals",
    "create_strategy_deployment", "list_strategy_deployments", "stop_strategy_deployment",
    "run_paper_session", "list_paper_runs", "run_python_project",
    "run_event_driven_backtest", "run_vectorized_backtest", "simulate_transaction_costs",
    "simulate_slippage", "simulate_spread", "simulate_market_impact",
    "run_out_of_sample_test", "run_bootstrap_test", "compare_backtests",
    "run_multiple_testing_diagnostics", "price_option", "implied_volatility",
    "analyze_option_strategy", "build_continuous_contract", "run_regime_monte_carlo",
    "grade_strategy_edge", "analyse_trade_log",
    "list_strategy_venues", "run_prop_firm_simulation", "list_prop_firm_rules",
    "generate_edge_report",
    "get_run_manifest", "reproduce_experiment", "start_research_session",
    "pre_register_hypothesis", "record_trial", "research_journal",
    "list_research_sessions",
    "optimize_portfolio", "analyze_portfolio_risk", "stress_portfolio",
    "backtest_option_chain", "futures_term_structure", "futures_roll_cost",
    "export_research_report", "run_quant_bench",
    "list_method_families", "get_method_card", "recommend_methods",
    "scan_market_structure", "generate_method_hypotheses",
    "synthesize_method_strategy", "combine_methods", "mine_methods",
    "mine_universe_methods", "scan_current_setups", "scan_universe_setups",
    "generate_trading_playbook",
    "save_discovered_method", "list_discovered_methods",
    "promote_discovered_method",
    "ideate_quant_hypotheses", "run_quant_research_session",
    "research_search_papers", "research_get_paper", "research_get_citations",
    "research_extract_method", "research_compare_methods", "research_get_evidence",
    "research_method_matrix", "research_visualize",
    "quant_list_methods", "quant_get_method", "quant_specify_method",
    "quant_reproduce_method", "quant_validate_method", "quant_attach_implementation",
    "quant_register_method",
    "quant_build_dossier", "quant_list_dossiers",
    "register_local_dataset", "list_local_datasets",
    "diagnose_experiment", "save_python_strategy",
    "quant_run_card", "quant_risk_xray", "quant_break_suite",
    "quant_mine_papers", "quant_parse_broker_csv",
)

__all__ = ["QUANT_TOOLS"]
