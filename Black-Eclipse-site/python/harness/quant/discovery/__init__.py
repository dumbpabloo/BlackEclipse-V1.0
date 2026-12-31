"""Quant method discovery — find, adapt and invent tradable methods.

This package is the *point* of quant mode, not a side feature:

  * `taxonomy`    — the method families a user can understand and choose from;
  * `library`     — method cards and fit-ranked recommendations;
  * `diagnostics` — what the data actually looks like (trend, mean reversion,
                    seasonality, volatility clustering, cointegration);
  * `hypotheses`  — testable hypotheses derived from those diagnostics;
  * `synthesize`  — turn a method into a valid StrategySpec;
  * `miner`       — search parameterizations and compositions, with IS/OOS
                    evidence and an honest trial count.

The engine computes; the library records. Nothing here invents a result.

Exports are lazily resolved so importing a light submodule (e.g. `taxonomy` or
`hypotheses`) does not drag in the research loop, pandas or the full engine.
"""

from __future__ import annotations

from typing import Any

_EXPORTS: dict[str, tuple[str, str]] = {
    "blueprint_families": (".blueprints", "blueprint_families"),
    "check_blueprint_data_availability": (".blueprints", "check_blueprint_data_availability"),
    "get_blueprint": (".blueprints", "get_blueprint"),
    "get_blueprints_attribution": (".blueprints", "get_blueprints_attribution"),
    "list_blueprints": (".blueprints", "list_blueprints"),
    "analyze_structure": (".diagnostics", "analyze_structure"),
    "generate_hypotheses": (".hypotheses", "generate_hypotheses"),
    "get_method_card": (".library", "get_method_card"),
    "list_method_families": (".library", "list_method_families"),
    "recommend_methods": (".library", "recommend_methods"),
    "fetch_literature_context": (".llm_ideation", "fetch_literature_context"),
    "ideate_hypotheses_llm": (".llm_ideation", "ideate_hypotheses_llm"),
    "synthesize_strategy_llm": (".llm_synthesizer", "synthesize_strategy_llm"),
    "mine_methods": (".miner", "mine_methods"),
    "run_quant_research_session": (".research_loop", "run_quant_research_session"),
    "build_strategy": (".synthesize", "build_strategy"),
    "build_combination": (".synthesize", "build_combination"),
}

__all__ = [
    "analyze_structure",
    "blueprint_families",
    "build_combination",
    "build_strategy",
    "check_blueprint_data_availability",
    "fetch_literature_context",
    "generate_hypotheses",
    "get_blueprint",
    "get_blueprints_attribution",
    "get_method_card",
    "ideate_hypotheses_llm",
    "list_blueprints",
    "list_method_families",
    "mine_methods",
    "recommend_methods",
    "run_quant_research_session",
    "synthesize_strategy_llm",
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
