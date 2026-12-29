"""First-class read-only R&D tools registered on Eclipse's ONE ToolRegistry.

Exposes the Phase 1–5 R&D capabilities directly to chat & Research Mode turns
so the agent executes them in 1 fast call instead of wandering through dozens
of code-mode probes:
  * `hypothesis_spec_validate` — validates a structured `HypothesisSpec` JSON
  * `quant_evolve_eval`        — 4-stage fail-fast gate (lint -> smoke -> backtest -> rigor)
  * `experiment_memory_search` — unified Experiment + QuantExperiment memory + chartData
  * `experiment_tree_decide`   — PUCT/MCTS tree parent selection + diversity + merge + bandit
"""

from __future__ import annotations

from typing import Any

from ..hypotheses.schema import FalsificationCriteria, hypothesis_spec_summary, validate_hypothesis_spec
from ..quant.evolve_eval import evaluate_staged
from ..research_mode.arm_selector import QuantArmBandit
from ..tools import ToolDefinition, ToolRegistry
from .outcome_memory import query_research_memory
from .tree_scheduler import build_diversity_context, select_next_parent, should_trigger_merge

RD_TOOLS: tuple[str, ...] = (
    "hypothesis_spec_validate",
    "quant_evolve_eval",
    "experiment_memory_search",
    "experiment_tree_decide",
)


def _schema(props: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required or []}


def register_rd_tools(registry: ToolRegistry, host: Any) -> list[str]:
    """Register the 4 read-only R&D tools on `registry`."""

    async def _hypothesis_spec_validate(args: dict[str, Any], _ctx: Any) -> tuple[str, dict[str, Any]]:
        try:
            validated = validate_hypothesis_spec(args.get("spec"))
        except ValueError as exc:
            return f"Invalid HypothesisSpec: {exc}", {"status": "INVALID", "error": str(exc)}
        summary = hypothesis_spec_summary(validated)
        return (
            f"Valid HypothesisSpec ({summary['arm']}): {summary['title']} [bar: {summary['primaryMetric']}].",
            {"status": "OK", "spec": validated.model_dump(), "summary": summary},
        )

    async def _quant_evolve_eval(args: dict[str, Any], _ctx: Any) -> tuple[str, dict[str, Any]]:
        source = str(args.get("source") or "")
        falsification = args.get("falsification")
        criteria = None
        if isinstance(falsification, dict) and falsification:
            try:
                criteria = FalsificationCriteria.model_validate(falsification)
            except Exception as exc:  # noqa: BLE001
                return f"Invalid falsification criteria: {exc}", {"status": "INVALID_CRITERIA", "error": str(exc)}
        result = evaluate_staged(
            source,
            criteria=criteria,
            backtest_metrics=args.get("backtestMetrics") if isinstance(args.get("backtestMetrics"), dict) else None,
            parent_primary_value=args.get("parentPrimaryValue"),
        )
        payload = {"status": "OK" if result.passed else "FAILED", **result.to_dict()}
        if result.passed:
            return "4-stage quant evaluation PASSED.", payload
        return (
            f"4-stage quant evaluation FAILED at {result.failedStage} ({result.failureSignature}): {result.nextDebugHint}",
            payload,
        )

    async def _experiment_memory_search(args: dict[str, Any], _ctx: Any) -> tuple[str, dict[str, Any]]:
        store = getattr(getattr(host, "experiments", None), "store", None)
        pack = query_research_memory(
            store,
            query=str(args.get("query") or ""),
            arm=args.get("arm"),
            top_wins=max(0, min(20, int(args.get("topWins") if args.get("topWins") is not None else 5))),
            top_failures=max(0, min(20, int(args.get("topFailures") if args.get("topFailures") is not None else 5))),
            include_quant_experiments=bool(args.get("includeQuantExperiments", True)),
        )
        return (
            f"Found {len(pack['wins'])} win(s) and {len(pack['failures'])} failed/refuted attempt(s).",
            {"status": "OK", **pack},
        )

    async def _experiment_tree_decide(args: dict[str, Any], _ctx: Any) -> tuple[str, dict[str, Any]]:
        store = getattr(getattr(host, "experiments", None), "store", None)
        exps = (store.list_experiments(None, include_archived=False) or []) if store is not None else []
        metrics_by_exp: dict[str, list[dict[str, Any]]] = {}
        if store is not None:
            for exp in exps[-40:]:
                eid = str(exp.get("id") or "")
                if eid:
                    metrics_by_exp[eid] = store.list_metrics(eid, ok_only=True, limit=12) or []
        strategy = str(args.get("strategy") or "puct_mcts")
        primary_metric = str(args.get("primaryMetric") or "netSharpe")
        try:
            sel = select_next_parent(
                exps,
                metrics_by_exp,
                strategy=strategy,
                max_parallel_traces=max(1, min(4, int(args.get("maxParallelTraces") or 2))),
                c_puct=float(args.get("cPuct") or 1.0),
                primary_metric=primary_metric,
            )
        except ValueError as exc:
            return f"Invalid tree decision arguments: {exc}", {"status": "INVALID", "error": str(exc)}
        div = build_diversity_context(exps, metrics_by_exp, target_parent_id=sel.parentId, primary_metric=primary_metric)
        merge = should_trigger_merge(
            exps, metrics_by_exp,
            elapsed_ratio=float(args.get("elapsedRatio") or 0.0),
            primary_metric=primary_metric,
        )
        bandit_preview = QuantArmBandit().decide({}, validated_lineages=len(merge.get("parents") or []))
        return (
            f"Tree decision ({sel.strategy}): parent={sel.parentId or 'NEW_ROOT'} ({sel.reason}); bandit suggests {bandit_preview['arm']}.",
            {
                "status": "OK",
                "selection": {
                    "parentId": sel.parentId, "isNewRoot": sel.isNewRoot,
                    "strategy": sel.strategy, "reason": sel.reason, "scores": sel.scores,
                },
                "diversity": div,
                "merge": merge,
                "banditPreview": bandit_preview,
            },
        )

    specs = [
        (
            "hypothesis_spec_validate",
            "Validate a structured falsifiable HypothesisSpec JSON (scenarioAnalysis, falsification, codingSketch) before running compute.",
            _hypothesis_spec_validate,
            _schema({"spec": {"type": "object"}}, ["spec"]),
        ),
        (
            "quant_evolve_eval",
            "Run the 4-stage fail-fast quant evaluator (Stage 1 look-ahead AST lint -> Stage 2 smoke -> Stage 3 backtest metrics -> Stage 4 DSR/PBO rigor gates). Catches shift(-1)/bfill/center=True instantly.",
            _quant_evolve_eval,
            _schema(
                {
                    "source": {"type": "string"},
                    "falsification": {"type": "object"},
                    "backtestMetrics": {"type": "object"},
                    "parentPrimaryValue": {"type": "number"},
                },
                ["source"],
            ),
        ),
        (
            "experiment_memory_search",
            "Search unified experiment memory across both Experiment (verified_locator) and QuantExperiment (quant_run_record), returning wins, refuted failures, and ready-to-plot chartData.",
            _experiment_memory_search,
            _schema(
                {
                    "query": {"type": "string"},
                    "arm": {"type": "string"},
                    "topWins": {"type": "integer"},
                    "topFailures": {"type": "integer"},
                    "includeQuantExperiments": {"type": "boolean"},
                }
            ),
        ),
        (
            "experiment_tree_decide",
            "Run PUCT/MCTS/SOTA tree parent selection, diversity guidance, late-budget merge check, and contextual bandit arm preview over the current Experiment tree.",
            _experiment_tree_decide,
            _schema(
                {
                    "strategy": {"type": "string"},
                    "maxParallelTraces": {"type": "integer"},
                    "cPuct": {"type": "number"},
                    "primaryMetric": {"type": "string"},
                    "elapsedRatio": {"type": "number"},
                }
            ),
        ),
    ]
    added: list[str] = []
    for name, description, handler, schema in specs:
        if registry.get(name) is not None:
            continue
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema, handler=handler,
            timeout_ms=30_000, permission="read", risk="low", effect=None,
        ))
        added.append(name)
    return added


__all__ = ["RD_TOOLS", "register_rd_tools"]
