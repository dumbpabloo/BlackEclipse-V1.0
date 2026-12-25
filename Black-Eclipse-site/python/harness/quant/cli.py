"""Quant & Research CLI — thin command surface over stored runs, cards, X-Ray, exports & routing.

Usage (from `Black-Eclipse-site/python/`):

    python -m harness.cli quant list [--strategy ID] [--limit N] [--json]
    python -m harness.cli quant card (EXPERIMENT_ID | --digest SHA256) [--json]
    python -m harness.cli quant xray EXPERIMENT_ID [--markdown] [--json]
    python -m harness.cli quant export EXPERIMENT_ID --fmt html|notebook|csv_folds|csv_equity|csv_trades [--json]
    python -m harness.cli quant replay (--digest SHA256 | --experiment ID) [--json]
    python -m harness.cli quant route SYMBOL [--json]
    python -m harness.cli quant alpha zoos [--json]
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any, Optional

from .errors import ExperimentNotFound, QuantError
from .report_export import _EXPORT_FORMATS, export_experiment
from .risk_xray import build_risk_xray, render_risk_xray_markdown
from .run_card import build_run_card, find_experiment_by_digest
from .symbols import parse_symbol_route


def _emit(args: argparse.Namespace, data: Any, summary: str) -> int:
    if getattr(args, "json", False):
        print(json.dumps(data, indent=2, default=str))
        return 0
    print(summary)
    return 0


def _open_store() -> Any:
    from ..persistence import AgentMemoryStore
    from .store import QuantStore

    return QuantStore(AgentMemoryStore())


def _resolve_experiment(store: Any, exp_id: str, digest: str) -> tuple[dict[str, Any], Optional[dict[str, Any]], dict[str, Any]]:
    if digest:
        exp = find_experiment_by_digest(store, digest)
    elif exp_id:
        exp = store.get_experiment(exp_id)
    else:
        raise QuantError("provide an experiment id or --digest")
    eid = exp["id"]
    try:
        manifest = store.get_run_manifest(eid)
    except Exception:  # noqa: BLE001 - old experiments may lack manifests
        manifest = None
    try:
        artifact = store.read_artifact(eid)
    except Exception:  # noqa: BLE001
        artifact = {}
    return exp, manifest, artifact


def _build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", help="emit JSON output")

    parser = argparse.ArgumentParser(prog="harness.cli quant", description="BlackEclipse Quant & Research CLI")
    sub = parser.add_subparsers(dest="action", required=True)

    p_list = sub.add_parser("list", parents=[common], help="list stored quant experiments")
    p_list.add_argument("--strategy", default=None, help="filter by strategy id")
    p_list.add_argument("--limit", type=int, default=20, help="max experiments to list")

    p_card = sub.add_parser("card", parents=[common], help="show canonical Run Card")
    p_card.add_argument("experiment_id", nargs="?", default="", help="experiment id")
    p_card.add_argument("--digest", default="", help="manifest SHA-256 digest (or unique prefix)")

    p_xray = sub.add_parser("xray", parents=[common], help="show Risk X-Ray diagnostic")
    p_xray.add_argument("experiment_id", help="experiment id")
    p_xray.add_argument("--markdown", action="store_true", help="render Markdown output")

    p_export = sub.add_parser("export", parents=[common], help="export experiment report or CSV")
    p_export.add_argument("experiment_id", help="experiment id")
    p_export.add_argument("--fmt", default="html", choices=list(_EXPORT_FORMATS))

    p_replay = sub.add_parser("replay", parents=[common], help="inspect replay manifest/card by digest or id")
    p_replay.add_argument("--digest", default="", help="manifest SHA-256 digest (or unique prefix)")
    p_replay.add_argument("--experiment", default="", help="experiment id")

    p_route = sub.add_parser("route", parents=[common], help="parse symbol source-routing prefix and market hint")
    p_route.add_argument("symbol", help="symbol specifier (e.g. local:AAPL.US, jdds:US:SPY)")

    p_alpha = sub.add_parser("alpha", parents=[common], help="Alpha Collection utilities")
    p_alpha.add_argument("alpha_action", choices=["collection", "zoos"], help="list available Alpha Collection families")

    p_papers = sub.add_parser("papers", parents=[common], help="search/plan academic papers and math alphas")
    p_papers.add_argument("topic", help="research topic, alpha idea, or math formula query")
    p_papers.add_argument("--regime", default="", help="optional market regime hint")
    p_papers.add_argument("--as-of", dest="as_of", default=None, help="point-in-time cutoff YYYY-MM-DD")
    p_papers.add_argument("--live", action="store_true", help="fetch live results from arXiv + OpenAlex")
    p_papers.add_argument("--limit", type=int, default=5, help="max screened papers to return")

    p_loop = sub.add_parser("loop", parents=[common], help="plan a 7-stage Ask->Research->Combine->Test->Break->Improve->Output run")
    p_loop.add_argument("query", help="natural-language research or strategy prompt")
    p_loop.add_argument("--lane", default=None, choices=["quick", "audit", "lab"], help="override speed lane")
    p_loop.add_argument("--persona", default=None, choices=["investor", "quant", "data_scientist"], help="override persona")
    p_loop.add_argument("--regime", default="", help="optional market regime hint (trending|mean_reverting|neutral)")

    return parser


def run_cli(argv: Optional[list[str]] = None) -> int:
    args = _build_parser().parse_args(argv)
    action = args.action
    try:
        if action == "route":
            route = parse_symbol_route(args.symbol).to_dict()
            return _emit(
                args,
                route,
                f"source={route['source'] or 'auto'} dataset={route['dataset'] or '-'} "
                f"symbol={route['symbol']} market={route['market'] or '-'}",
            )
        if action == "alpha":
            from ..factors.zoo import (
                ACADEMIC_FACTORS,
                ALPHA101_FACTORS,
                FUNDAMENTAL_FACTORS,
                GTJA191_FACTORS,
                QLIB158_FACTORS,
                ZOO_FACTORS,
            )

            families = [
                {"id": "academic", "count": len(ACADEMIC_FACTORS)},
                {"id": "alpha101", "count": len(ALPHA101_FACTORS)},
                {"id": "qlib158", "count": len(QLIB158_FACTORS)},
                {"id": "gtja191", "count": len(GTJA191_FACTORS)},
                {"id": "fundamental", "count": len(FUNDAMENTAL_FACTORS)},
            ]
            return _emit(
                args,
                {"collections": families, "zoos": families, "totalFactors": len(ZOO_FACTORS)},
                f"{len(families)} Alpha Collection family/families ({len(ZOO_FACTORS)} factors total)",
            )
        if action == "papers":
            from .discovery.paper_miner import build_paper_search_queries, mine_research_papers

            if not args.live:
                plan = build_paper_search_queries(args.topic, regime=args.regime, as_of=args.as_of)
                result = {
                    "status": "PLAN_READY",
                    "live": False,
                    "plan": plan,
                    "papers": [],
                    "excluded": [],
                    "warnings": [],
                }
            else:
                import asyncio

                result = asyncio.run(mine_research_papers(
                    args.topic,
                    regime=args.regime,
                    as_of=args.as_of,
                    limit=args.limit,
                    live=True,
                ))
            return _emit(
                args,
                result,
                f"papers status={result['status']} included={len(result['papers'])} "
                f"warnings={len(result['warnings'])}",
            )
        if action == "loop":
            from .discovery.brief import build_research_brief
            from .discovery.combiner import find_regime_candidates
            from .discovery.paper_miner import build_paper_search_queries

            brief = build_research_brief(args.query, lane=args.lane, persona=args.persona)
            candidates = find_regime_candidates(args.regime) if brief.track == "quant_ds" else []
            knowledge_plan = (
                build_paper_search_queries(brief.query, regime=args.regime, as_of=brief.as_of)
                if brief.budgets.max_papers > 0
                else None
            )
            payload = {
                "brief": brief.to_dict(),
                "starterCandidates": candidates,
                "knowledgePlan": knowledge_plan,
            }
            return _emit(
                args,
                payload,
                f"lane={brief.lane} track={brief.track} persona={brief.persona} "
                f"symbols={len(brief.routes)} budget={brief.budgets.time_budget_sec}s "
                f"knowledge={brief.budgets.knowledge_tier}",
            )

        store = _open_store()
        if action == "list":
            rows = store.list_experiments(strategy_id=args.strategy, limit=args.limit)
            return _emit(args, {"experiments": rows, "count": len(rows)}, f"{len(rows)} experiment(s)")
        if action == "card":
            exp, manifest, artifact = _resolve_experiment(store, args.experiment_id, args.digest)
            card = build_run_card(exp, manifest, artifact=artifact)
            return _emit(
                args,
                card,
                f"{card['experimentId']} · digest={card['manifestDigest'] or 'unavailable'} · "
                f"warnings={card['warningCount']}",
            )
        if action == "xray":
            exp, _manifest, artifact = _resolve_experiment(store, args.experiment_id, "")
            xray = build_risk_xray(exp, artifact)
            if args.markdown and not args.json:
                print(render_risk_xray_markdown(xray))
                return 0
            return _emit(
                args,
                xray,
                f"{xray['experimentId']} · available={','.join(xray['availableSections']) or 'none'} "
                f"unavailable={','.join(xray['unavailableSections']) or 'none'}",
            )
        if action == "export":
            result = export_experiment(store, args.experiment_id, fmt=args.fmt)
            summary = f"exported {result['format']} -> {result['path']}"
            return _emit(args, {k: v for k, v in result.items() if k != "content"}, summary)
        if action == "replay":
            exp, manifest, artifact = _resolve_experiment(store, args.experiment, args.digest)
            card = build_run_card(exp, manifest, artifact=artifact)
            payload = {
                "ready": bool(manifest and manifest.get("digest")),
                "card": card,
                "reason": None if (manifest and manifest.get("digest")) else "no stored run manifest digest",
            }
            return _emit(
                args,
                payload,
                f"replay target {card['experimentId']} (digest={card['manifestDigest'] or 'unavailable'})",
            )
    except (ExperimentNotFound, QuantError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    return 0


__all__ = ["run_cli"]
