"""W3.3 — progressive tool disclosure: mode, threshold, tiers, catalogue block.

The bound tool schema is the expensive part of the prompt. When it crosses the
configured share of the model window, Eclipse binds the tools that must stay on
the graph's execution path (effectful, interactive, the discovery core) and
lists the rest cheaply. The hidden tail is still reachable through the EXISTING
`tool_search` / `tool_invoke` pair — this module does not add a second dispatch
path.

Modes (`HARNESS_TOOL_DISCLOSURE`):

  * `off`  — never narrow (byte-identical to the eager surface);
  * `on`   — always narrow (when the discovery pair is bound);
  * `auto` — narrow only when the measured schema cost crosses
             `HARNESS_TOOL_DISCLOSURE_THRESHOLD_PCT` of a KNOWN window.

`HARNESS_LAZY_TOOLS=1` remains a deprecated alias for `on`; the registry flag
wins whenever it is set.

An unknown window no longer forces an eager surface. When the measured schema
alone crosses `ABSOLUTE_SCHEMA_BUDGET_TOKENS`, `auto` narrows anyway: hiding a
READ-ONLY tool behind `tool_search`/`tool_invoke` is reversible, while sending
853 schemas (~100k tokens) to a model is not. The plan still records
`window=None`, so the unknown stays honest and visible in telemetry.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from .config import flags
from .context_budget import tool_schema_text
from .eclipse_memory.profile import estimate_tokens
from .tool_bm25 import rank_tools

#: Always bound when disclosure narrows the surface. Kept identical to the
#: Round 5 / C3 lazy core so a run that enabled lazy mode sees no regression.
CORE_TOOLS = frozenset({
    "tool_search",
    "tool_invoke",
    "load_tool_schema",
    "read_tool_output",
    "response_block_schema",
    "response_style_guide",
    "response_validate",
    "clarify",
})

#: The bounded fan-out surface. `/subagents` tells the model to call `delegate`
#: once, so these must survive BOTH query ranking and the bound-schema budget —
#: not just be discoverable. They are read-only orchestration; each child is
#: narrowed by the parent's own surface, so binding them cannot widen authority.
DELEGATION_TOOLS = frozenset({
    "delegate", "delegate_async", "delegate_status", "delegate_result",
    "delegate_cancel", "delegate_steer", "delegate_wait",
})

#: Registry reads that must be bound to EVERY run that can reach a strategy,
#: backtest or quant tool. A tool the agent can only find by guessing a verb is
#: a routing failure: "create a strategy" surfaces build verbs and the registry
#: stays invisible, so ``create_strategy`` mints a duplicate. These are
#: read-only and cheap, and are protected from query ranking AND the bound-schema
#: budget (see `_fit_bound_budget`).
REGISTRY_TOOLS = frozenset({"list_strategies", "model_catalog"})

#: Read-only tools that dominate real run traffic (counted from
#: HarnessEvent.tool.requested invokedTool across the QA/chat database: tool_code
#: 3294, broker_* ~4000, get_ohlcv 359, get_market_data 202, get_quote 197,
#: get_historical_prices 182, portfolio_get 175, finance_calc 113, analysis_run
#: 476, web_search 132, web_extract 215). Binding them eagerly removes a
#: tool_search round-trip from ordinary finance questions (QA O1 latency).
HOT_TOOLS = frozenset({
    "tool_code", "analysis_run", "finance_calc", "get_quote", "get_market_data",
    "get_market_snapshot", "get_historical_prices", "get_ohlcv", "portfolio_get",
    "web_search", "web_extract", "broker_quote", "broker_bars", "broker_account",
    "broker_positions", "broker_symbol_info",
})

#: Any one of these on the surface means the turn can reach the strategy
#: registry, so the registry reads above are bound unconditionally.
STRATEGY_REACH_TOOLS = frozenset({
    "create_strategy", "load_strategy", "update_strategy", "validate_strategy",
    "clone_strategy", "version_strategy", "archive_strategy", "archive_strategies",
    "resolve_strategy", "run_backtest", "run_portfolio_backtest",
    "run_event_driven_backtest", "run_vectorized_backtest", "run_walk_forward",
    "run_out_of_sample_test", "optimize_parameters", "run_monte_carlo",
    "run_sensitivity_analysis", "run_robustness_analysis",
})


def bind_registry_tools(allowed: Optional[set[str]], registry: Any) -> Optional[set[str]]:
    """Bind the registry reads when the surface can reach a strategy engine.

    Additive by design: it only adds a read-only tool that exists in the
    registry. A surface that cannot reach strategy/backtest/quant stays exactly
    as it was.
    """
    if allowed is None or not (set(allowed) & STRATEGY_REACH_TOOLS):
        return allowed
    names = set(getattr(registry, "names", lambda: [])())
    extra = REGISTRY_TOOLS & names
    return set(allowed) | extra if extra else allowed

#: Catalogue tier budgets (estimated tokens). Tier 1 is the useful default;
#: tier 2 drops descriptions (keeping tool names so the model can call them
#: without blind `tool_search` round-trips); tier 3 names only domain counts.
TIER1_TOKENS = 6_000
TIER2_TOKENS = 4_000
TIER3_TOKENS = 500

#: The absolute schema ceiling for `auto` when the context window is UNKNOWN.
#: A window we cannot name is not a reason to ship 100k tokens of tool schemas:
#: above this budget the read-only long tail is hidden (and stays reachable).
ABSOLUTE_SCHEMA_BUDGET_TOKENS = 24_000

#: Hard ceiling for the BOUND schema after disclosure. `ABSOLUTE` decides
#: WHETHER to narrow; this decides HOW FAR. Only discretionary READ-ONLY tools
#: are removed (effectful, interactive and CORE tools stay bound by invariant),
#: so the floor is their collective schema cost. Override with
#: HARNESS_BOUND_SCHEMA_BUDGET_TOKENS.
BOUND_SCHEMA_BUDGET_TOKENS = 24_000


def _bound_budget_tokens(environ: Optional[Mapping[str, str]] = None) -> int:
    try:
        raw = int((environ or os.environ).get("HARNESS_BOUND_SCHEMA_BUDGET_TOKENS") or 0)
        return raw if raw > 0 else BOUND_SCHEMA_BUDGET_TOKENS
    except (TypeError, ValueError):
        return BOUND_SCHEMA_BUDGET_TOKENS

#: Read-only tools that stay bound even when the turn's query ranks nothing
#: (greetings, one-word turns): the ordinary data path must never require a
#: discovery round-trip. Only names present in the allowlist are kept.
FOCUS_READ_TOOLS = frozenset({
    "get_quote", "market_get_quote", "get_historical_prices",
    "market_get_ohlcv", "get_market_cap", "get_fx_rate",
    "get_fundamentals", "fundamentals_get_company_profile",
    "fundamentals_get_financials", "financial_resolve_entity",
    "financial_providers", "get_capability_matrix", "get_coverage",
    "get_source_health", "get_research_health",
    "research_search", "research_search_news", "research_retrieve_source",
    "macro_get_series", "web_search", "web_extract", "page_extract",
    "pdf_extract", "structured_extract", "web_scrape", "scraper_run",
    "analysis_run", "notebook_cell", "finance_calc", "finance_metrics", "finance_growth",
    "finance_series", "finance_valuation", "memory", "session_search",
    "skill_list", "skill_view",
    # The native strategy chain must never need a discovery round-trip: a
    # "find/create a strategy" turn keeps these visible even when query ranking
    # would otherwise hide the read-only tail.
    "list_strategies", "load_strategy", "create_strategy", "validate_strategy",
    "list_method_families", "recommend_methods", "get_method_card",
    "synthesize_method_strategy", "combine_methods", "mine_methods",
    "scan_market_structure",
    "run_backtest", "run_python_strategy", "run_walk_forward",
    "run_robustness_analysis", "diagnose_experiment", "grade_strategy_edge",
    "render_quant_figures", "research_search_papers", "research_extract_method",
    "list_local_datasets",
    "model_catalog",
    # Core financial modeling, portfolio, trading-team and bot/broker reads:
    # keep the primary investing + trading-bot workflows visible without a
    # discovery round-trip.
    "financial_model_build", "portfolio_get", "trading_team_review",
    "bot_list", "bot_get", "broker_connections", "broker_account",
    "broker_positions", "parallel_execute", "dependency_graph",
    # An explicit `/subagents` request must reach `delegate` without a discovery
    # hop; hiding it sends the model to the unrelated A2A `delegate_task` /
    # `spawn_agent` pair. `_fit_bound_budget` also protects this set.
    *DELEGATION_TOOLS,
})

#: The coding counterpart of FOCUS_READ_TOOLS. A coding turn must never lose its
#: read/search/inspect half to query ranking: a prompt like "make the failing
#: test pass" ranks finance vocabulary poorly, and a model that must call
#: `tool_search` before it can `read_file` burns a step on every hop. These are
#: the tools the code profiles declare; only names already in the allowlist are
#: kept, so a finance-only run is unaffected.
CODE_FOCUS_READ_TOOLS = frozenset({
    # project + repository
    "workspace_status", "workspace_list", "workspace_read", "workspace_docs",
    "workspace_diff", "project_rules", "git_status",
    # filesystem inspection
    "list_directory", "read_file", "search_text", "search_files",
    "search_symbols", "find_references", "file_metadata", "file_hash",
    "file_permissions", "verify_file", "validate_changes",
    # code intelligence
    "code_get_definition", "code_find_references", "code_find_symbol",
    "code_search_symbols", "code_get_hover", "code_get_diagnostics",
    "code_get_document_symbols", "code_get_imports", "code_get_exports",
    "code_get_dependencies", "code_get_dependents", "code_get_project_structure",
    "code_parse_file", "code_analyze_file", "code_get_relevant_context",
    "code_intel_status", "code_find_related_tests",
    # undo visibility
    "checkpoint_list", "checkpoint_diff",
})

#: How many query-ranked read-only tools stay bound on top of the focus set.
DEFAULT_MAX_READ_TOOLS = 32

_TIER1_DESCRIPTION_CHARS = 120
_TRUTHY = frozenset({"1", "true", "yes", "on", "enable", "enabled"})


@dataclass
class DisclosurePlan:
    """The resolved decision and everything the run needs to explain it."""

    mode: str = "off"
    enabled: bool = False
    reason: str = ""
    tier: Optional[int] = None
    allowed: Optional[set[str]] = None
    hidden: tuple[str, ...] = ()
    advertised: tuple[str, ...] = ()
    schema_tokens: int = 0
    bound_tokens: int = 0
    bound_budget: int = 0
    budget_removed: int = 0
    catalogue_tokens: int = 0
    saved_tokens: int = 0
    window: Optional[int] = None
    threshold_pct: int = 8
    catalogue_block: str = ""
    max_read_tools: int = DEFAULT_MAX_READ_TOOLS

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "enabled": self.enabled,
            "reason": self.reason,
            "tier": self.tier,
            "hiddenTools": len(self.hidden),
            "advertisedTools": len(self.advertised),
            "toolSchemaTokens": self.schema_tokens,
            "boundSchemaTokens": self.bound_tokens,
            "boundBudgetTokens": self.bound_budget,
            "budgetRemoved": self.budget_removed,
            "catalogueTokens": self.catalogue_tokens,
            "savedTokens": self.saved_tokens,
            "window": self.window,
            "windowUnknown": self.window is None,
            "thresholdPct": self.threshold_pct,
            "maxReadTools": self.max_read_tools,
        }


def _truthy(raw: Any) -> bool:
    return str(raw or "").strip().lower() in _TRUTHY


def disclosure_mode(environ: Optional[Mapping[str, str]] = None) -> str:
    """Resolve the one disclosure mode, honouring the legacy lazy alias."""
    env = os.environ if environ is None else environ
    if "HARNESS_TOOL_DISCLOSURE" not in env and "HARNESS_LAZY_TOOLS" in env:
        return "on" if _truthy(env.get("HARNESS_LAZY_TOOLS")) else "off"
    return flags.get_flag("HARNESS_TOOL_DISCLOSURE", environ=env)


def disclosure_threshold_pct(environ: Optional[Mapping[str, str]] = None) -> int:
    return flags.get_int("HARNESS_TOOL_DISCLOSURE_THRESHOLD_PCT", environ=environ)


def schema_tokens(names: set[str], registry: Any) -> int:
    """Measured cost of the bound schemas for `names` (the same rendering the
    context budget uses, so the saving is comparable to the real overhead)."""
    try:
        return int(estimate_tokens(tool_schema_text(registry.schemas(sorted(names)))))
    except Exception:  # noqa: BLE001 - a measurement must never break a run
        return 0


def _one_line(text: Any, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit]


def _domain(tool: Any) -> str:
    return str(getattr(tool, "domain", "") or "other").strip() or "other"


def _tier1(tools: list[Any]) -> str:
    return "\n".join(
        f"- {getattr(tool, 'name', '')}: "
        f"{_one_line(getattr(tool, 'description', ''), _TIER1_DESCRIPTION_CHARS)}"
        f" [{_domain(tool)}]"
        for tool in tools
    )


def _tier2(tools: list[Any]) -> str:
    return "\n".join(
        f"- {getattr(tool, 'name', '')} [{_domain(tool)}]" for tool in tools
    )


def _tier3(tools: list[Any]) -> str:
    counts: dict[str, int] = {}
    for tool in tools:
        counts[_domain(tool)] = counts.get(_domain(tool), 0) + 1
    return "\n".join(f"- {domain}: {count} tools" for domain, count in sorted(counts.items()))


def build_catalogue(hidden: list[Any]) -> tuple[int, str]:
    """Choose the cheapest tier that still names what exists.

    Deterministic: sorted by name, no clock, no model. Returns `(tier, block)`.
    The header explains how to reach a hidden tool and states the invariant
    that effectful tools are never hidden.
    """
    ordered = sorted(hidden, key=lambda tool: str(getattr(tool, "name", "")))
    header = (
        "## Tool catalogue (not bound)\n"
        "These tools exist but are not in the bound schema. Find one with "
        "`tool_search`, then run a READ-ONLY tool with `tool_invoke`. "
        "Effectful tools are always bound.\n"
    )
    for tier, render, budget in (
        (1, _tier1, TIER1_TOKENS),
        (2, _tier2, TIER2_TOKENS),
        (3, _tier3, TIER3_TOKENS),
    ):
        body = render(ordered)
        block = f"{header}\n{body}" if body else header
        if estimate_tokens(block) <= budget:
            return tier, block
    return 3, f"{header}\n{_tier3(ordered)}"


def _must_bind(tool: Any) -> bool:
    if getattr(tool, "interactive", False):
        return True
    if getattr(tool, "effect", None):
        return True
    return str(getattr(tool, "permission", "read")) != "read"


def _fit_bound_budget(
    kept: set[str],
    allowed: set[str],
    registry: Any,
    ranked_order: list[str],
    budget: int,
) -> tuple[set[str], int]:
    """Remove discretionary READ-ONLY tools until the bound schema fits.

    Effectful, interactive and CORE tools are never removed: hiding one would
    put it outside `tool_invoke`'s read-only reach. Removal order is deliberate:
    unranked tools first (the focus set's long tail), then ranked tools from the
    WORST rank backwards. That keeps the query-relevant tools longest.
    """
    must: set[str] = set()
    for name in allowed:
        tool = registry.get(name) if hasattr(registry, "get") else None
        if tool is not None and _must_bind(tool):
            must.add(name)
    protected = (
        must
        | (CORE_TOOLS & allowed)
        | (HOT_TOOLS & allowed)
        | (REGISTRY_TOOLS & allowed)
        | (DELEGATION_TOOLS & allowed)
    )
    discretionary = [name for name in kept if name not in protected]
    if not discretionary:
        return kept, 0

    rank_index = {name: index for index, name in enumerate(ranked_order)}
    unranked = sorted((n for n in discretionary if n not in rank_index), reverse=True)
    ranked_tail = sorted(
        (n for n in discretionary if n in rank_index),
        key=lambda n: rank_index[n],
        reverse=True,
    )
    costs = {name: schema_tokens({name}, registry) for name in discretionary}
    total = schema_tokens(kept & allowed, registry)
    removed = 0
    for name in [*unranked, *ranked_tail]:
        if total <= budget:
            break
        kept.discard(name)
        total -= costs.get(name, 0)
        removed += 1
    return kept, removed


#: Intent-routed specialist tool bundles. When progressive disclosure narrows
#: the ~853-tool catalog, matching the user's domain intent pins the focused
#: specialist bundle immediately so the model does not waste turns searching.
_RESEARCH_INTENT_WORDS = frozenset({
    "research", "invest", "investment", "analyze", "analysis", "valuation",
    "dcf", "earnings", "thesis", "fundamentals", "financials", "stock",
    "equity", "company", "filings", "10-k", "10-q", "intrinsic", "moat",
})
_QUANT_INTENT_WORDS = frozenset({
    "strategy", "backtest", "quant", "quantitative", "factor", "alpha",
    "sharpe", "drawdown", "walk-forward", "walkforward", "monte", "carlo",
    "optimize", "robustness", "signal", "momentum", "mean-reversion", "model",
})
_TRADING_INTENT_WORDS = frozenset({
    "bot", "bots", "mt5", "metatrader", "broker", "order", "orders",
    "execute", "execution", "mandate", "shadow", "demo", "live", "trade",
    "trading", "position", "positions", "autobot", "autonomous",
})

RESEARCH_BUNDLE_TOOLS = frozenset({
    "get_quote", "get_historical_prices", "get_fundamentals",
    "fundamentals_get_company_profile", "fundamentals_get_financials",
    "financial_resolve_entity", "finance_valuation", "finance_metrics",
    "finance_growth", "financial_model_build", "research_search",
    "research_search_news", "macro_get_series", "parallel_execute",
    "dependency_graph",
})
QUANT_BUNDLE_TOOLS = frozenset({
    "list_strategies", "load_strategy", "create_strategy", "validate_strategy",
    "run_backtest", "run_walk_forward", "run_monte_carlo",
    "run_robustness_analysis", "optimize_parameters", "grade_strategy_edge",
    "model_catalog", "parallel_execute", "dependency_graph",
})
TRADING_BUNDLE_TOOLS = frozenset({
    "bot_list", "bot_get", "bot_create", "bot_update", "bot_status",
    "bot_history", "broker_connections", "broker_account", "broker_positions",
    "broker_orders", "broker_quote", "broker_bars", "trading_team_review",
    "trading_team_create_candidate", "trading_team_apply_candidate",
    "list_strategies",
})


def intent_specialist_tools(query: str) -> frozenset[str]:
    """Return the specialist tool bundle(s) matching the query's domain intent."""
    tokens = {
        tok.strip(".,?!:;()[]\"'").lower()
        for tok in str(query or "").split()
        if tok.strip()
    }
    if not tokens:
        return frozenset()
    pinned: set[str] = set()
    if tokens & _RESEARCH_INTENT_WORDS:
        pinned |= RESEARCH_BUNDLE_TOOLS
    if tokens & _QUANT_INTENT_WORDS:
        pinned |= QUANT_BUNDLE_TOOLS
    if tokens & _TRADING_INTENT_WORDS:
        pinned |= TRADING_BUNDLE_TOOLS
    return frozenset(pinned)


def resolve_disclosure(
    allowed: Optional[set[str]],
    registry: Any,
    *,
    window: Optional[int] = None,
    query: str = "",
    max_read_tools: int = DEFAULT_MAX_READ_TOOLS,
    environ: Optional[Mapping[str, str]] = None,
) -> DisclosurePlan:
    """Resolve the disclosure decision for one run's allowlist.

    `query` focuses the read-only tail: the tools most relevant to this turn
    stay bound, the rest are catalogued. It never removes an effectful,
    interactive or core tool, so authority is unchanged.

    When narrowing is active the schema-on-demand tool is installed here, if it
    is not already registered: it is needed exactly when a tool is catalogued but
    its schema is not bound. The install is idempotent and read-only.
    """
    from .tool_schema_load import install_tool_schema_load  # noqa: PLC0415

    install_tool_schema_load(registry)
    allowed = bind_registry_tools(allowed, registry)
    mode = disclosure_mode(environ)
    threshold = disclosure_threshold_pct(environ)
    plan = DisclosurePlan(
        mode=mode, allowed=allowed, window=window, threshold_pct=threshold,
        max_read_tools=max(0, int(max_read_tools)),
    )
    if allowed is None or not allowed:
        plan.reason = "unbounded surface"
        return plan
    if mode == "off":
        plan.reason = "mode off"
        return plan
    if not {"tool_search", "tool_invoke"} <= set(allowed):
        plan.reason = "discovery pair not bound"
        return plan

    eager = schema_tokens(allowed, registry)
    plan.schema_tokens = eager
    # Record the bound cost even when no narrowing happens, so a reader can
    # compare it with the eager figure without inferring it.
    plan.bound_tokens = eager
    plan.bound_budget = _bound_budget_tokens(environ)
    if mode == "auto":
        if window:
            if eager < int(window * threshold / 100):
                plan.reason = "below threshold"
                return plan
        elif eager < ABSOLUTE_SCHEMA_BUDGET_TOKENS:
            # No declared window and a small surface: the honest conservative
            # choice is to stay eager.
            plan.reason = "window unknown"
            return plan
        # An unknown window with an oversized schema falls through: narrowing a
        # read-only tail is reversible, a 100k-token schema is not.

    kept: set[str] = set()
    readable: list[Any] = []
    for name in sorted(allowed):
        tool = registry.get(name) if hasattr(registry, "get") else None
        if tool is None:
            kept.add(name)  # never silently drop a name the registry cannot explain
            continue
        if _must_bind(tool):
            kept.add(name)
            continue
        readable.append(tool)

    kept |= CORE_TOOLS & set(allowed)
    kept |= HOT_TOOLS & set(allowed)
    kept |= FOCUS_READ_TOOLS & set(allowed)
    kept |= CODE_FOCUS_READ_TOOLS & set(allowed)
    kept |= intent_specialist_tools(query) & set(allowed)
    # Focus the REST of the read-only tail on this turn. The model keeps the
    # tools a data/research answer needs and reaches the long tail through the
    # existing tool_search/tool_invoke pair.
    remaining = [
        tool for tool in readable
        if str(getattr(tool, "name", "")) not in kept
    ]
    ranked_order: list[str] = []
    if remaining and plan.max_read_tools:
        if str(query or "").strip():
            ranked = rank_tools(query, remaining, plan.max_read_tools)
        else:
            ranked = sorted(remaining, key=lambda tool: str(getattr(tool, "name", "")))[
                : plan.max_read_tools
            ]
        ranked_order = [str(getattr(tool, "name", "")) for tool in ranked]
        kept |= set(ranked_order)

    # `ABSOLUTE_SCHEMA_BUDGET_TOKENS` decides IF we narrow; this budget decides
    # HOW FAR. Read-only tools only, so the safety surface is unchanged.
    budget = plan.bound_budget
    kept, budget_removed = _fit_bound_budget(kept, set(allowed), registry, ranked_order, budget)

    hidden_tools = [
        tool for tool in readable
        if str(getattr(tool, "name", "")) not in kept
    ]
    if not hidden_tools:
        plan.reason = "nothing to hide"
        return plan

    tier, block = build_catalogue(hidden_tools)
    narrowed = kept & set(allowed)
    narrowed_tokens = schema_tokens(narrowed, registry)
    catalogue_tokens = int(estimate_tokens(block))
    plan.enabled = True
    plan.reason = "active"
    plan.tier = tier
    plan.allowed = narrowed
    plan.hidden = tuple(str(getattr(tool, "name", "")) for tool in hidden_tools)
    plan.advertised = tuple(sorted(narrowed))
    plan.bound_tokens = narrowed_tokens
    plan.bound_budget = budget
    plan.budget_removed = budget_removed
    plan.catalogue_tokens = catalogue_tokens
    plan.catalogue_block = block
    plan.saved_tokens = max(0, eager - narrowed_tokens - catalogue_tokens)
    return plan


def apply_disclosure(
    allowed: Optional[set[str]],
    registry: Any,
    *,
    window: Optional[int] = None,
    environ: Optional[Mapping[str, str]] = None,
) -> DisclosurePlan:
    """Convenience wrapper returning only the plan (the caller reads `.allowed`)."""
    return resolve_disclosure(allowed, registry, window=window, environ=environ)


def catalogue_payload(plan: DisclosurePlan) -> str:
    """A JSON-safe catalogue payload for tests/operators (not sent to the model)."""
    return json.dumps(plan.to_dict(), sort_keys=True)


__all__ = [
    "ABSOLUTE_SCHEMA_BUDGET_TOKENS",
    "CORE_TOOLS",
    "CODE_FOCUS_READ_TOOLS",
    "DELEGATION_TOOLS",
    "DEFAULT_MAX_READ_TOOLS",
    "DisclosurePlan",
    "FOCUS_READ_TOOLS",
    "REGISTRY_TOOLS",
    "STRATEGY_REACH_TOOLS",
    "TIER1_TOKENS",
    "TIER2_TOKENS",
    "TIER3_TOKENS",
    "apply_disclosure",
    "bind_registry_tools",
    "build_catalogue",
    "catalogue_payload",
    "disclosure_mode",
    "disclosure_threshold_pct",
    "resolve_disclosure",
    "schema_tokens",
]
