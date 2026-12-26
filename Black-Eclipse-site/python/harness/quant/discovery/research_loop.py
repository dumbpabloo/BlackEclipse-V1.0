"""Iterative LLM-driven quant research loop.

A real quant does not run a static 13-point grid and stop. Each round:

  1. Diagnose the market structure (Hurst, variance ratios, vol clustering).
  2. Gather empirical literature context (when online and enabled).
  3. Ideate novel, falsifiable hypotheses via the LLM, passing prior tested and
     rejected hypotheses so Eclipse does not repeat itself.
  4. Synthesize each hypothesis into a validated `StrategySpec` using the full
     indicator & expression DSL (with auto-repair if schema or `rules.trace` fails).
  5. Evaluate deterministically on chronological IS/OOS splits with realistic
     costs plus a 2x cost-stress run, counting EVERY trial in Deflated Sharpe.
  6. Run an LLM Quant Critic over the real metrics to promote, refine, or
     reject-and-pivot in the next round.

All numbers come from the deterministic backtest engine; nothing is fabricated.
"""

from __future__ import annotations

import copy
import json
from typing import Any, Awaitable, Callable, Optional

import numpy as np

from ..data import build_dataset, series_from_rows
from ..engine import BacktestConfig, run_backtest
from ..errors import QuantError
from ..factor_attribution import evaluate_diversification_gate
from ..leakage_replay import replay_positions_prefix_check
from ..multiple_testing import deflated_sharpe
from ..strategy import parse_strategy
from ..validation import returns_from_equity
from .diagnostics import analyze_structure
from .llm_ideation import (
    LLMCaller,
    _extract_json,
    fetch_literature_context,
    ideate_hypotheses_llm,
)
from .llm_synthesizer import synthesize_strategy_llm
from .miner import _split_rows
from .pre_critic import infer_market_type, review_hypothesis_pre_backtest

EventCallback = Callable[[str, dict[str, Any]], Awaitable[None]]


def _run_eval(
    spec_dict: dict[str, Any],
    symbol: str,
    rows: list[dict[str, Any]],
    interval: str,
    *,
    cost_multiplier: float = 1.0,
) -> dict[str, Any]:
    scaled = copy.deepcopy(spec_dict)
    if cost_multiplier != 1.0:
        exec_cfg = scaled.setdefault("execution", {})
        for key in ("commission", "slippage", "spread"):
            part = exec_cfg.get(key)
            if isinstance(part, dict) and isinstance(part.get("value"), (int, float)):
                part["value"] = float(part["value"]) * cost_multiplier
    dataset = build_dataset({symbol: series_from_rows(symbol, interval, rows, source="research_loop")})
    result = run_backtest(parse_strategy(scaled), dataset, BacktestConfig())
    return {
        "sharpe": result.metrics.get("sharpe"),
        "totalReturn": result.metrics.get("total_return"),
        "maxDrawdown": result.metrics.get("max_drawdown"),
        "winRate": result.metrics.get("win_rate"),
        "profitFactor": result.metrics.get("profit_factor"),
        "tradeCount": result.metrics.get("trade_count"),
        "returns": returns_from_equity([p["equity"] for p in result.equity_curve]),
    }


def _heuristic_verdict(trial: dict[str, Any]) -> dict[str, Any]:
    oos = trial.get("outOfSample") or {}
    stress = trial.get("costStress2x") or {}
    trades = int(oos.get("tradeCount") or 0)
    sharpe = oos.get("sharpe")
    stress_sharpe = stress.get("sharpe")
    if trades < 3:
        return {"verdict": "reject_and_pivot", "reason": "Too few OOS trades (< 3) to evaluate."}
    if sharpe is not None and sharpe > 0.5 and (stress_sharpe is None or stress_sharpe > 0):
        return {"verdict": "promote_candidate", "reason": "Positive OOS Sharpe that survives 2x cost stress."}
    if sharpe is not None and sharpe > 0:
        return {"verdict": "refine", "reason": "Positive OOS Sharpe, but degraded under 2x cost stress; tighten turnover/filtering."}
    return {"verdict": "reject_and_pivot", "reason": "Negative or zero OOS Sharpe after costs."}


async def _critique_round(
    round_trials: list[dict[str, Any]],
    *,
    llm_call: Optional[LLMCaller],
) -> list[dict[str, Any]]:
    if not round_trials:
        return []
    if llm_call is None:
        return [
            {"hypothesisId": t["hypothesis"]["id"], **_heuristic_verdict(t)}
            for t in round_trials
        ]
    compact = [
        {
            "hypothesisId": t["hypothesis"]["id"],
            "title": t["hypothesis"]["title"],
            "thesis": t["hypothesis"]["thesis"],
            "inSample": t.get("inSample"),
            "outOfSample": t.get("outOfSample"),
            "costStress2x": t.get("costStress2x"),
            "trace": t.get("trace"),
        }
        for t in round_trials
    ]
    system = (
        "You are a skeptical quant portfolio manager auditing backtest results. "
        "For each candidate, diagnose WHY it worked or failed (overfitting, whipsaw, "
        "cost drag, low trade count, regime mismatch) and output ONLY a JSON list of "
        "objects with keys: hypothesisId, verdict (promote_candidate|refine|reject_and_pivot), "
        "diagnosis, nextAction."
    )
    try:
        raw = await llm_call(system, json.dumps(compact, ensure_ascii=False, indent=2))
        parsed = _extract_json(raw)
        if isinstance(parsed, list):
            return parsed
    except Exception:  # noqa: BLE001 - fall back to deterministic critique
        pass
    return [
        {"hypothesisId": t["hypothesis"]["id"], **_heuristic_verdict(t), "diagnosis": "fallback heuristic critique"}
        for t in round_trials
    ]


async def run_quant_research_session(
    rows: list[dict[str, Any]],
    *,
    symbol: str,
    interval: str = "1d",
    goal: str = "",
    llm_call: Optional[LLMCaller],
    ctx: Any = None,
    use_literature: bool = True,
    max_rounds: int = 3,
    candidates_per_round: int = 3,
    oos_fraction: float = 0.3,
    prior_hypotheses: Optional[list[dict[str, Any]]] = None,
    on_event: Optional[EventCallback] = None,
    market_type: Optional[str] = None,
    use_pre_critic: bool = False,
    check_prefix_replay: bool = False,
    check_diversification: bool = False,
    max_correlation: float = 0.60,
    max_pca_concentration: float = 0.50,
) -> dict[str, Any]:
    """Run a bounded, iterative LLM quant research session with real trial accounting."""
    if not rows:
        raise QuantError("no bars supplied")
    if llm_call is None:
        return {
            "status": "UNAVAILABLE",
            "symbol": symbol,
            "interval": interval,
            "goal": goal,
            "rounds": [],
            "survivors": [],
            "trialCount": 0,
            "error": "No LLM caller is configured. Connect an LLM provider to run AI quant research.",
        }

    is_rows, oos_rows = _split_rows(rows, oos_fraction)
    diagnostics = analyze_structure(rows, interval=interval, oos_fraction=oos_fraction)

    async def emit(kind: str, data: dict[str, Any]) -> None:
        if on_event is not None:
            await on_event(kind, data)

    literature = {"status": "SKIPPED", "citations": []}
    if use_literature:
        literature = await fetch_literature_context(symbol, goal, ctx=ctx)
        await emit("research.literature", literature)

    history: list[dict[str, Any]] = list(prior_hypotheses or [])
    critique_feedback: list[dict[str, Any]] = []
    all_trials: list[dict[str, Any]] = []
    rounds_out: list[dict[str, Any]] = []
    trial_is_sharpes: list[float] = []
    resolved_market_type = infer_market_type(symbol, override=market_type)

    for round_idx in range(1, max(1, min(int(max_rounds), 5)) + 1):
        await emit("research.round_start", {"round": round_idx, "maxRounds": max_rounds})

        ideation = await ideate_hypotheses_llm(
            symbol=symbol,
            interval=interval,
            goal=goal,
            diagnostics=diagnostics,
            llm_call=llm_call,
            literature=literature,
            prior_hypotheses=history,
            critique_feedback=critique_feedback or None,
            count=max(1, min(int(candidates_per_round), 5)),
        )
        if ideation.get("status") != "OK":
            rounds_out.append({
                "round": round_idx,
                "status": ideation.get("status"),
                "error": ideation.get("error"),
                "trials": [],
                "critiques": [],
            })
            break

        hypotheses = ideation["hypotheses"]
        round_trials: list[dict[str, Any]] = []

        for hyp in hypotheses:
            hyp["status"] = "testing"
            history.append(hyp)
            await emit("research.hypothesis", {"round": round_idx, "hypothesis": hyp})

            if use_pre_critic:
                pre_verdict = await review_hypothesis_pre_backtest(
                    hyp, market_type=resolved_market_type, llm_call=llm_call
                )
                await emit("research.pre_critic", {
                    "round": round_idx,
                    "hypothesisId": hyp["id"],
                    "preCritic": pre_verdict,
                })
                if not pre_verdict.get("passes", True):
                    reason = "; ".join(
                        filter(None, [
                            str(pre_verdict.get("reasoning") or ""),
                            ", ".join(pre_verdict.get("killReasons") or []),
                        ])
                    ) or "pre-backtest critic killed hypothesis"
                    hyp["status"] = "rejected"
                    hyp["rejectionReason"] = f"pre_critic: {reason}"
                    round_trials.append({
                        "hypothesis": hyp,
                        "status": "pre_critic_killed",
                        "preCritic": pre_verdict,
                    })
                    critique_feedback.append({
                        "hypothesisId": hyp["id"],
                        "verdict": "reject_and_pivot",
                        "diagnosis": hyp["rejectionReason"],
                    })
                    continue

            synth = await synthesize_strategy_llm(
                hyp, symbol=symbol, interval=interval, llm_call=llm_call, sample_rows=is_rows,
            )
            if not synth.get("valid") or not synth.get("spec"):
                hyp["status"] = "rejected"
                hyp["rejectionReason"] = "; ".join(synth.get("issues") or ["synthesis failed"])
                round_trials.append({
                    "hypothesis": hyp,
                    "status": "invalid_spec",
                    "issues": synth.get("issues") or [],
                    "attempts": synth.get("attempts", 0),
                })
                continue

            spec = synth["spec"]
            if check_prefix_replay:
                parsed_spec = parse_strategy(spec)

                def _equity_series(subset_rows: list[dict[str, Any]]) -> list[float]:
                    ds = build_dataset({
                        symbol: series_from_rows(symbol, interval, subset_rows, source="research_loop")
                    })
                    res = run_backtest(parsed_spec, ds, BacktestConfig())
                    return [float(p.get("equity", 0.0)) for p in res.equity_curve]

                try:
                    full_eq = _equity_series(is_rows)
                    replay = replay_positions_prefix_check(
                        _equity_series,
                        is_rows,
                        full_eq,
                        timestamps=[r.get("timestamp") for r in is_rows],
                    )
                except Exception as exc:  # noqa: BLE001
                    replay = {"status": "UNAVAILABLE", "passed": None, "note": str(exc)}
                if replay.get("passed") is False:
                    hyp["status"] = "rejected"
                    hyp["rejectionReason"] = str(replay.get("reason") or "unstable_positions")
                    round_trials.append({
                        "hypothesis": hyp,
                        "status": "unstable_positions",
                        "prefixReplay": replay,
                        "spec": spec,
                    })
                    continue
            try:
                is_m = _run_eval(spec, symbol, is_rows, interval)
                oos_m = _run_eval(spec, symbol, oos_rows, interval)
                stress_m = _run_eval(spec, symbol, oos_rows, interval, cost_multiplier=2.0)
            except Exception as exc:  # noqa: BLE001
                hyp["status"] = "rejected"
                hyp["rejectionReason"] = f"backtest error: {exc}"
                round_trials.append({
                    "hypothesis": hyp,
                    "status": "backtest_error",
                    "error": str(exc),
                    "spec": spec,
                })
                continue

            if is_m.get("sharpe") is not None:
                trial_is_sharpes.append(float(is_m["sharpe"]) / np.sqrt(252.0))

            trial_record = {
                "round": round_idx,
                "hypothesis": hyp,
                "status": "evaluated",
                "spec": spec,
                "trace": synth.get("trace") or {},
                "attempts": synth.get("attempts", 1),
                "inSample": {k: v for k, v in is_m.items() if k != "returns"},
                "outOfSample": {k: v for k, v in oos_m.items() if k != "returns"},
                "costStress2x": {k: v for k, v in stress_m.items() if k != "returns"},
                "_oos_returns": oos_m.get("returns") or [],
            }
            all_trials.append(trial_record)
            round_trials.append(trial_record)
            await emit("research.backtest", {
                "round": round_idx,
                "hypothesisId": hyp["id"],
                "title": hyp["title"],
                "inSample": trial_record["inSample"],
                "outOfSample": trial_record["outOfSample"],
                "costStress2x": trial_record["costStress2x"],
            })

        evaluated = [t for t in round_trials if t.get("status") == "evaluated"]
        critiques = await _critique_round(evaluated, llm_call=llm_call)
        critique_map = {str(c.get("hypothesisId")): c for c in critiques if isinstance(c, dict)}
        for t in evaluated:
            c = critique_map.get(t["hypothesis"]["id"]) or _heuristic_verdict(t)
            t["critique"] = c
            verdict = str(c.get("verdict") or "reject_and_pivot")
            if verdict == "promote_candidate":
                t["hypothesis"]["status"] = "validated"
            elif verdict == "refine":
                t["hypothesis"]["status"] = "exploring"
            else:
                t["hypothesis"]["status"] = "rejected"
                t["hypothesis"]["rejectionReason"] = str(c.get("diagnosis") or c.get("reason") or "")
        critique_feedback = critiques
        await emit("research.critique", {"round": round_idx, "critiques": critiques})

        rounds_out.append({
            "round": round_idx,
            "status": "OK",
            "trials": [{k: v for k, v in t.items() if k != "_oos_returns"} for t in round_trials],
            "critiques": critiques,
        })

    # Honest Deflated Sharpe across ALL evaluated trials in the session.
    candidates = [
        t for t in all_trials
        if (t.get("critique") or {}).get("verdict") == "promote_candidate"
        or (t.get("outOfSample") or {}).get("sharpe") is not None
        and float((t.get("outOfSample") or {}).get("sharpe") or 0) > 0
    ]
    candidates.sort(key=lambda t: -float((t.get("outOfSample") or {}).get("sharpe") or -99))

    if check_diversification and len(candidates) > 1:
        survivors: list[dict[str, Any]] = []
        accepted_rets: list[list[float]] = []
        for cand in candidates:
            cand_rets = [float(x) for x in (cand.get("_oos_returns") or [])]
            div = evaluate_diversification_gate(
                cand_rets,
                accepted_rets,
                max_correlation=max_correlation,
                max_pca_concentration=max_pca_concentration,
            )
            cand["diversification"] = div
            if div.get("passed") is False:
                cand["hypothesis"]["status"] = "rejected"
                cand["hypothesis"]["rejectionReason"] = str(div.get("rejectionReason") or "redundant")
                continue
            survivors.append(cand)
            if cand_rets:
                accepted_rets.append(cand_rets)
    else:
        survivors = candidates

    evaluated_all = [t for t in all_trials if t.get("status") == "evaluated" and t.get("spec")]
    evaluated_all.sort(
        key=lambda t: (
            float((t.get("outOfSample") or {}).get("sharpe") or -999.0),
            float((t.get("inSample") or {}).get("sharpe") or -999.0),
            float((t.get("outOfSample") or {}).get("tradeCount") or 0.0),
        ),
        reverse=True,
    )
    best_available = survivors[0] if survivors else (evaluated_all[0] if evaluated_all else None)
    refinement_hint = (
        None if survivors else (
            "No declarative hypothesis cleared OOS Sharpe > 0. Persist `bestAvailable` as "
            "an exploratory/paper candidate, inspect its critique diagnosis, or escalate to "
            "the Python Strategy SDK (`save_python_strategy` + `run_python_strategy`) for "
            "session/regime/stateful logic or pull a longer historical dataset."
        )
    )

    dsr = None
    dsr_target = survivors[0] if survivors else best_available
    if dsr_target and dsr_target.get("_oos_returns"):
        dsr = deflated_sharpe(
            [float(x) for x in dsr_target["_oos_returns"]],
            trial_sharpes=trial_is_sharpes if len(trial_is_sharpes) >= 2 else None,
        )

    for t in all_trials:
        t.pop("_oos_returns", None)

    summary = {
        "status": "OK",
        "symbol": symbol,
        "interval": interval,
        "goal": goal,
        "isBars": len(is_rows),
        "oosBars": len(oos_rows),
        "diagnostics": {
            "structure": diagnostics.get("structure"),
            "metrics": diagnostics.get("metrics") or {},
        },
        "literature": literature,
        "trialCount": len(all_trials),
        "deflatedSharpe": dsr,
        "rounds": rounds_out,
        "survivors": survivors,
        "bestAvailable": best_available,
        "refinementHint": refinement_hint,
        "warnings": [
            "Every evaluated hypothesis counts toward the real trial count and Deflated Sharpe Ratio.",
            "Surviving candidates must still pass walk-forward, Monte-Carlo, and robustness gates before live use.",
        ],
    }
    await emit("research.done", {"trialCount": len(all_trials), "survivorCount": len(survivors)})
    return summary


__all__ = ["run_quant_research_session"]
