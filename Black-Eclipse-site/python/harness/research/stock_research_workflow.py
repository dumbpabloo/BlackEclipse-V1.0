"""End-to-end stock research workflow (free-first + Alexandria + quant engine).

Orchestrates:
  1. Canonical instrument resolution (global market/exchange aware).
  2. Free-first baseline retrieval through `FinancialRetrievalLayer`:
     current_quote, historical_prices, company_profile, financial_statements,
     macro_series (risk-free rate).
  3. Optional Alexandria enrichment (only when configured & within credit budget):
     sec_filings, earnings_transcripts, institutional_ownership, short_interest,
     dark_pool, analyst_ratings.
  4. Point-in-time admissibility filtering (`as_of`), source attribution,
     EvidenceStore persistence, and cross-source conflict detection.
  5. Deterministic quantitative analysis via the existing
     `research.finance_analysis.security_analysis` engine (never duplicated).
  6. Honest Free vs. Paid Credits usage summary.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any, Optional

from ..retrieval.contract import FinancialRetrievalRequest
from .alexandria_evidence import record_evidence, to_evidence
from .finance_analysis import security_analysis
from .web_pricing import CostLedger


def _extract_price_observations(result: Any) -> list[dict[str, Any]]:
    """Extract normalized `{date, value}` bars from a `historical_prices` result."""
    if result is None:
        return []
    for obj in getattr(result, "objects", None) or []:
        val = getattr(obj, "value", None)
        if isinstance(val, list):
            obs: list[dict[str, Any]] = []
            for row in val:
                if not isinstance(row, dict):
                    continue
                d = row.get("date") or row.get("timestamp") or row.get("t")
                c = row.get("close") if row.get("close") is not None else row.get("value")
                if d is not None and isinstance(c, (int, float)):
                    obs.append({"date": str(d)[:10], "value": float(c)})
            if obs:
                return obs
        elif isinstance(val, dict):
            bars = val.get("bars") or val.get("series") or val.get("observations")
            if isinstance(bars, list):
                obs = []
                for row in bars:
                    if not isinstance(row, dict):
                        continue
                    d = row.get("date") or row.get("timestamp") or row.get("t")
                    c = row.get("close") if row.get("close") is not None else row.get("value")
                    if d is not None and isinstance(c, (int, float)):
                        obs.append({"date": str(d)[:10], "value": float(c)})
                if obs:
                    return obs
    return []


def _extract_risk_free_rate(result: Any) -> Optional[float]:
    """Pull a decimal risk-free rate from a macro result when available."""
    if result is None:
        return None
    for obj in getattr(result, "objects", None) or []:
        val = getattr(obj, "value", None)
        if isinstance(val, (int, float)):
            # Macro yield series are typically reported in percent (e.g. 4.25 -> 0.0425).
            return float(val) / 100.0 if abs(float(val)) > 0.25 else float(val)
    return None


def _extract_fundamentals_dict(result: Any) -> dict[str, Any]:
    """Extract numeric fundamental inputs from a structured retrieval result."""
    out: dict[str, Any] = {}
    if result is None:
        return out
    for obj in getattr(result, "objects", None) or []:
        name = str(getattr(obj, "name", "") or "").strip()
        val = getattr(obj, "value", None)
        if isinstance(val, (int, float)) and name:
            out[name] = float(val)
        elif isinstance(val, dict):
            for k, v in val.items():
                if isinstance(v, (int, float)):
                    out[str(k)] = float(v)
    return out


def _result_summary(result: Any) -> dict[str, Any]:
    if result is None:
        return {"status": "UNAVAILABLE", "sources": [], "objectCount": 0}
    sources = sorted({
        getattr(getattr(obj, "source", None), "source", "")
        for obj in (getattr(result, "objects", None) or [])
        if getattr(getattr(obj, "source", None), "source", None)
    })
    conflicts = [
        c.model_dump() if hasattr(c, "model_dump") else c
        for c in (getattr(result, "conflicts", None) or [])
    ]
    return {
        "status": getattr(result, "status", "UNAVAILABLE"),
        "sources": sources,
        "objectCount": len(getattr(result, "objects", None) or []),
        "conflicts": conflicts,
        "warnings": list(getattr(result, "warnings", None) or []),
    }


async def run_stock_research_dossier(
    *,
    ticker: str,
    market: str = "US",
    layer: Any,
    as_of: Optional[str] = None,
    include_alexandria: bool = True,
    evidence_store: Any = None,
    source_sink: Any = None,
    fundamentals_override: Optional[dict[str, Any]] = None,
    risk_free_rate_override: Optional[float] = None,
    valuation_inputs: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Execute a complete, auditable stock research dossier workflow."""
    sym = (ticker or "").strip().upper()
    mkt = (market or "US").strip().upper()
    research_id = f"stock-{sym}-{uuid.uuid4().hex[:8]}"
    started_at = dt.datetime.now(dt.timezone.utc).isoformat()
    cost_ledger = CostLedger()

    sections: dict[str, Any] = {}
    evidence_ids: list[str] = []
    pit_rejections: list[dict[str, str]] = []
    all_conflicts: list[dict[str, Any]] = []

    def _track_result(section_key: str, res: Any) -> None:
        summary = _result_summary(res)
        sections[section_key] = summary
        for c in summary.get("conflicts") or []:
            all_conflicts.append({"section": section_key, **c} if isinstance(c, dict) else {"section": section_key, "detail": str(c)})
        for obj in getattr(res, "objects", None) or []:
            raw = getattr(obj, "raw", None)
            if isinstance(raw, dict) and raw.get("billingMode") == "cloud_credits":
                credits = raw.get("creditsUsed")
                if isinstance(credits, (int, float)) and not raw.get("cached"):
                    cost_ledger.record_credits(str(raw.get("provider") or "alexandria"), float(credits))
                ev, rej = to_evidence(
                    {
                        "status": "OK",
                        "provider": raw.get("provider"),
                        "capability": raw.get("capability"),
                        "content": getattr(obj, "value", None),
                        "metadata": {
                            "sourceUrl": getattr(getattr(obj, "source", None), "url", None),
                            "publishedAt": getattr(obj, "publishedAt", None),
                            "title": getattr(getattr(obj, "source", None), "title", None),
                        },
                        "retrievedAt": getattr(getattr(obj, "source", None), "retrievedAt", None),
                        "creditsUsed": credits,
                        "cached": raw.get("cached"),
                    },
                    research_id=research_id,
                    entity_id=f"{mkt}:{sym}",
                    as_of=as_of,
                    metric=section_key,
                )
                if ev is not None:
                    record_evidence(ev, store=evidence_store, sink=source_sink)
                    evidence_ids.append(ev.evidenceId)
                elif rej:
                    pit_rejections.append({"section": section_key, "reason": rej})
            else:
                src_name = str(getattr(getattr(obj, "source", None), "source", "") or "native").lower()
                if src_name in ("jdds", "sec", "live_structured", "crypto", "fred"):
                    cost_ledger.by_provider.setdefault(src_name, 0.0)

    # 1. Free-first structured baseline through the Financial Data Gateway.
    base_types = (
        ("quote", "current_quote"),
        ("history", "historical_prices"),
        ("profile", "company_profile"),
        ("financials", "financial_statements"),
    )
    results_by_key: dict[str, Any] = {}
    for key, dtype in base_types:
        req = FinancialRetrievalRequest(
            objective=f"{key} for {mkt}:{sym}",
            dataType=dtype,  # type: ignore[arg-type]
            ticker=sym,
            market=mkt,
            endDate=as_of,
        )
        res = await layer.retrieve(req)
        results_by_key[key] = res
        _track_result(key, res)

    # Risk-free rate (optional macro read).
    rf_rate = risk_free_rate_override
    if rf_rate is None:
        macro_req = FinancialRetrievalRequest(
            objective="10-year Treasury yield risk-free rate",
            dataType="macro_series",
            ticker="DGS10",
            market="US",
            endDate=as_of,
        )
        macro_res = await layer.retrieve(macro_req)
        _track_result("macro_risk_free", macro_res)
        rf_rate = _extract_risk_free_rate(macro_res)

    # 2. Optional institutional enrichment (Alexandria-backed gateway types).
    if include_alexandria:
        enrichment_types = (
            ("filings", "sec_filings"),
            ("transcripts", "earnings_transcripts"),
            ("ownership", "institutional_ownership"),
            ("short_interest", "short_interest"),
            ("dark_pool", "dark_pool"),
            ("analyst_ratings", "analyst_ratings"),
        )
        for key, dtype in enrichment_types:
            req = FinancialRetrievalRequest(
                objective=f"{key} for {mkt}:{sym}",
                dataType=dtype,  # type: ignore[arg-type]
                ticker=sym,
                market=mkt,
                endDate=as_of,
            )
            res = await layer.retrieve(req)
            _track_result(key, res)

    # 3. Deterministic quantitative analysis (reuses Eclipse's ONE engine).
    price_obs = _extract_price_observations(results_by_key.get("history"))
    fundamentals = _extract_fundamentals_dict(results_by_key.get("financials"))
    if fundamentals_override:
        fundamentals.update(fundamentals_override)

    quant_payload: dict[str, Any] = {"frequency": "daily"}
    if price_obs:
        quant_payload["priceObservations"] = price_obs
    if rf_rate is not None:
        quant_payload["riskFreeRate"] = rf_rate
    if fundamentals:
        quant_payload["fundamentals"] = fundamentals
    if valuation_inputs:
        quant_payload["valuation"] = valuation_inputs

    quant_report: dict[str, Any]
    if price_obs or fundamentals or valuation_inputs:
        try:
            quant_report = security_analysis(quant_payload, now=as_of)
        except Exception as exc:  # noqa: BLE001
            quant_report = {"status": "UNAVAILABLE", "error": str(exc)}
    else:
        quant_report = {
            "status": "UNAVAILABLE",
            "reason": "No validated price history or fundamental inputs retrieved for quantitative computation.",
        }

    # Overall honest quality state.
    available_count = sum(1 for s in sections.values() if s.get("status") in ("OK", "PARTIAL"))
    if available_count == 0:
        quality_state = "UNAVAILABLE"
    elif available_count >= 4 and not all_conflicts:
        quality_state = "GOOD"
    elif available_count >= 2:
        quality_state = "PARTIAL"
    else:
        quality_state = "DEGRADED"

    # Extract Alexandria credit ledger snapshot if present on the layer.
    alex_source = getattr(layer, "_sources", {}).get("ALEXANDRIA")
    alex_client = getattr(alex_source, "client", None)
    credit_snapshot = alex_client.ledger.snapshot() if alex_client is not None else None

    return {
        "researchId": research_id,
        "instrument": {"symbol": sym, "market": mkt},
        "asOf": as_of,
        "startedAt": started_at,
        "qualityState": quality_state,
        "sections": sections,
        "conflicts": all_conflicts,
        "pointInTimeRejections": pit_rejections,
        "evidenceIds": evidence_ids,
        "quantitativeAnalysis": quant_report,
        "costBreakdown": {
            "freeProvidersUsed": sorted(k for k, v in cost_ledger.by_provider.items() if v == 0.0),
            "cloudCreditsUsed": cost_ledger.cloud_credits,
            "creditsByProvider": cost_ledger.credits_by_provider,
            "alexandriaBudget": credit_snapshot,
        },
    }


__all__ = ["run_stock_research_dossier"]
