"""LLM-driven hypothesis ideation & literature grounding for quant discovery.

Unlike `hypotheses.py` (which is a deterministic `if/elif` fallback over 5
textbook templates), this module calls the harness's configured LLM to propose
genuinely new, falsifiable trading hypotheses grounded in:

  * market-structure diagnostics (`analyze_structure`),
  * live literature / web research snippets (when available and online),
  * prior tested/rejected hypotheses from `hypotheses/registry.py` so Eclipse
    never loops the same failed ideas, and
  * the user's natural-language research goal.

If no LLM callable is available or the call fails, it degrades honestly with
`status="UNAVAILABLE"` rather than fabricating fake LLM ideas.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Optional

from ...hypotheses.registry import hypothesis_id, validate_status

LLMCaller = Callable[[str, str], Awaitable[str]]

_JSON_BLOCK_RE = re.compile(r"```(?:json)?\s*(\{.*?\}|\[.*?\])\s*```", re.DOTALL)


def _extract_json(text: str) -> Any:
    raw = (text or "").strip()
    match = _JSON_BLOCK_RE.search(raw)
    candidate = match.group(1) if match else raw
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        # Try slicing the outermost JSON array or object.
        for open_ch, close_ch in (("[", "]"), ("{", "}")):
            start = candidate.find(open_ch)
            end = candidate.rfind(close_ch)
            if start != -1 and end > start:
                try:
                    return json.loads(candidate[start : end + 1])
                except json.JSONDecodeError:
                    continue
        raise


def _compact_diagnostics(diagnostics: dict[str, Any]) -> dict[str, Any]:
    return {
        "structure": diagnostics.get("structure"),
        "metrics": diagnostics.get("metrics") or {},
        "outOfSampleStability": diagnostics.get("outOfSampleStability") or {},
        "seasonality": diagnostics.get("seasonality") or {},
        "insights": (diagnostics.get("insights") or [])[:8],
    }


def _compact_history(prior_hypotheses: list[dict[str, Any]], limit: int = 15) -> list[dict[str, Any]]:
    out = []
    for item in prior_hypotheses[:limit]:
        out.append({
            "id": item.get("id"),
            "title": item.get("title"),
            "status": item.get("status"),
            "thesis": str(item.get("thesis") or "")[:200],
            "rejectionReason": str(item.get("rejectionReason") or item.get("notes") or "")[:200],
        })
    return out


async def fetch_literature_context(
    symbol: str,
    goal: str,
    *,
    ctx: Any = None,
    max_results: int = 5,
) -> dict[str, Any]:
    """Gather empirical quant research snippets via the harness web tools if available.

    Returns an honest `UNAVAILABLE` envelope when offline or no web backend is bound.
    """
    query = f"quantitative trading strategy research {symbol} {goal} empirical out-of-sample".strip()
    try:
        from ...research.web_tools import web_search  # noqa: PLC0415
    except Exception:
        return {
            "status": "UNAVAILABLE",
            "query": query,
            "citations": [],
            "note": "web literature search is not available in this runtime",
        }
    try:
        _, payload = await web_search({"query": query, "limit": max_results}, ctx)
        results = (payload or {}).get("results") or []
        citations = [
            {
                "title": str(r.get("title") or ""),
                "url": str(r.get("url") or ""),
                "snippet": str(r.get("snippet") or r.get("content") or "")[:300],
            }
            for r in results[:max_results]
            if r.get("url") or r.get("title")
        ]
        return {
            "status": "OK" if citations else "UNAVAILABLE",
            "query": query,
            "citations": citations,
            "note": "" if citations else "no literature results returned",
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "status": "UNAVAILABLE",
            "query": query,
            "citations": [],
            "note": f"literature search unavailable: {exc}",
        }


def build_ideation_prompt(
    *,
    symbol: str,
    interval: str,
    goal: str,
    diagnostics: dict[str, Any],
    literature: dict[str, Any],
    prior_hypotheses: list[dict[str, Any]],
    critique_feedback: Optional[list[dict[str, Any]]],
    count: int,
) -> tuple[str, str]:
    system = (
        "You are a senior quantitative researcher. Think from first principles about "
        "market microstructure, behavioural biases, volatility regimes, flow/volume "
        "confirmation, and risk premia. NEVER repeat a previously tested or rejected "
        "hypothesis unless you explicitly transform its mechanism based on critique. "
        "Do NOT default to generic EMA-cross or plain RSI-30/70 templates unless there "
        "is a novel regime-conditional, multi-factor, or structural twist. "
        "Return ONLY valid JSON: a list of hypothesis objects with keys: "
        "title, thesis, edge_source, target_regime, signals_description, "
        "failure_modes (list), acceptance_criteria, invalidation_criteria, "
        "citations (list of urls/titles), engine_hint (rule_dsl|factor|ml), "
        "novelty_vs_prior."
    )
    user_payload = {
        "symbol": symbol,
        "interval": interval,
        "goal": goal or f"discover novel, robust risk-adjusted strategies for {symbol}",
        "requestedCount": count,
        "marketDiagnostics": _compact_diagnostics(diagnostics),
        "literatureContext": literature.get("citations") or [],
        "alreadyTestedDoNotRepeat": _compact_history(prior_hypotheses),
        "priorRoundCritique": critique_feedback or [],
    }
    return system, json.dumps(user_payload, ensure_ascii=False, indent=2)


def normalize_hypothesis(raw: dict[str, Any], *, symbol: str, interval: str,
                         existing_ids: list[str]) -> dict[str, Any]:
    now = datetime.now(timezone.utc).isoformat()
    title = str(raw.get("title") or "Untitled quant hypothesis").strip()
    hyp_id = hypothesis_id(title, now, existing_ids)
    existing_ids.append(hyp_id)
    status = validate_status(raw.get("status") or "exploring")
    return {
        "id": hyp_id,
        "title": title,
        "symbol": symbol,
        "interval": interval,
        "thesis": str(raw.get("thesis") or "").strip(),
        "edgeSource": str(raw.get("edge_source") or raw.get("edgeSource") or "").strip(),
        "targetRegime": str(raw.get("target_regime") or raw.get("targetRegime") or "all").strip(),
        "signalsDescription": str(
            raw.get("signals_description") or raw.get("signalsDescription") or ""
        ).strip(),
        "failureModes": list(raw.get("failure_modes") or raw.get("failureModes") or []),
        "acceptanceCriteria": str(
            raw.get("acceptance_criteria") or raw.get("acceptanceCriteria") or ""
        ).strip(),
        "invalidationCriteria": str(
            raw.get("invalidation_criteria") or raw.get("invalidationCriteria") or ""
        ).strip(),
        "citations": list(raw.get("citations") or []),
        "engineHint": str(raw.get("engine_hint") or raw.get("engineHint") or "rule_dsl"),
        "noveltyVsPrior": str(raw.get("novelty_vs_prior") or raw.get("noveltyVsPrior") or "").strip(),
        "status": status,
        "createdAt": now,
    }


async def ideate_hypotheses_llm(
    *,
    symbol: str,
    interval: str = "1d",
    goal: str = "",
    diagnostics: dict[str, Any],
    llm_call: Optional[LLMCaller],
    literature: Optional[dict[str, Any]] = None,
    prior_hypotheses: Optional[list[dict[str, Any]]] = None,
    critique_feedback: Optional[list[dict[str, Any]]] = None,
    count: int = 3,
) -> dict[str, Any]:
    """Generate novel, falsifiable quant hypotheses using the configured LLM."""
    if llm_call is None:
        return {
            "status": "UNAVAILABLE",
            "symbol": symbol,
            "interval": interval,
            "hypotheses": [],
            "literature": literature or {"status": "UNAVAILABLE", "citations": []},
            "error": "No LLM caller is configured for quant ideation.",
        }

    lit = literature or {"status": "UNAVAILABLE", "citations": []}
    prior = list(prior_hypotheses or [])
    system, user = build_ideation_prompt(
        symbol=symbol,
        interval=interval,
        goal=goal,
        diagnostics=diagnostics,
        literature=lit,
        prior_hypotheses=prior,
        critique_feedback=critique_feedback,
        count=max(1, min(int(count), 6)),
    )

    try:
        raw_text = await llm_call(system, user)
        parsed = _extract_json(raw_text)
    except Exception as exc:  # noqa: BLE001
        return {
            "status": "ERROR",
            "symbol": symbol,
            "interval": interval,
            "hypotheses": [],
            "literature": lit,
            "error": f"LLM ideation failed: {exc}",
        }

    items = parsed if isinstance(parsed, list) else (parsed.get("hypotheses") if isinstance(parsed, dict) else [])
    if not isinstance(items, list) or not items:
        return {
            "status": "ERROR",
            "symbol": symbol,
            "interval": interval,
            "hypotheses": [],
            "literature": lit,
            "error": "LLM did not return a non-empty list of hypotheses.",
        }

    existing_ids = [str(p.get("id")) for p in prior if p.get("id")]
    prior_titles = {str(p.get("title") or "").strip().lower() for p in prior}
    hypotheses: list[dict[str, Any]] = []
    skipped_duplicates = 0
    for item in items:
        if not isinstance(item, dict):
            continue
        title_norm = str(item.get("title") or "").strip().lower()
        if title_norm and title_norm in prior_titles:
            skipped_duplicates += 1
            continue
        hyp = normalize_hypothesis(item, symbol=symbol, interval=interval, existing_ids=existing_ids)
        prior_titles.add(title_norm)
        hypotheses.append(hyp)

    return {
        "status": "OK" if hypotheses else "ERROR",
        "symbol": symbol,
        "interval": interval,
        "hypotheses": hypotheses,
        "skippedDuplicates": skipped_duplicates,
        "literature": lit,
    }


__all__ = [
    "LLMCaller",
    "build_ideation_prompt",
    "fetch_literature_context",
    "ideate_hypotheses_llm",
    "normalize_hypothesis",
]
