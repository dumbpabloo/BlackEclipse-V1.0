"""Systematic literature-review mode for the evidence-driven research engine.

Extends the existing engine (no second loop): deterministic protocol, screening
ledger with exclusion reasons, citation metadata dedupe, and an evidence table
where every cell cites a verified evidence item. Missing data is UNAVAILABLE.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any, Optional

from .web_contracts import Evidence, ResearchGap, ResearchReport, ResearchRequest, WebResearchMandate
from .web_report import build_deterministic_report, render_report_markdown


def _clean(value: Any, limit: int = 400) -> str:
    return " ".join(str(value or "").split())[:limit]


def build_literature_protocol(question: str, request: ResearchRequest) -> dict[str, Any]:
    raw = request.literatureProtocol if isinstance(request.literatureProtocol, dict) else {}
    year_from = raw.get("dateFrom") or raw.get("yearFrom")
    year_to = raw.get("dateTo") or raw.get("yearTo")
    if not year_to and request.pointInTime:
        match = re.search(r"((?:19|20)\d{2})", str(request.pointInTime))
        if match:
            year_to = int(match.group(1))
    included = [str(x)[:200] for x in (raw.get("inclusionCriteria") or []) if str(x).strip()][:12]
    excluded = [str(x)[:200] for x in (raw.get("exclusionCriteria") or []) if str(x).strip()][:12]
    if not included:
        included = ["reports data, methods or synthesis relevant to the review question"]
    if not excluded:
        excluded = ["duplicate record", "outside the declared publication window"]
    try:
        max_rounds = int(raw.get("difficulty") or raw.get("maxRounds") or request.maxRounds or 1)
    except (TypeError, ValueError):
        max_rounds = 1
    protocol = {
        "question": _clean(raw.get("question") or question, 2000),
        "pico": raw.get("pico") if isinstance(raw.get("pico"), dict) else None,
        "dateFrom": int(year_from) if year_from not in (None, "") else None,
        "dateTo": int(year_to) if year_to not in (None, "") else None,
        "inclusionCriteria": included,
        "exclusionCriteria": excluded,
        "sourceTiers": [str(x)[:80] for x in (raw.get("sourceTiers") or []) if str(x).strip()][:12] or [
            "academic", "government", "official_filing", "regulator",
        ],
        "screeningTerms": [str(x)[:80] for x in (raw.get("screeningTerms") or []) if str(x).strip()][:12],
        "difficulty": max(1, min(10, max_rounds)),
    }
    protocol["protocolHash"] = "lp_" + hashlib.sha256(
        repr(sorted(protocol.items(), key=lambda kv: kv[0])).encode("utf-8")
    ).hexdigest()[:16]
    return protocol


def _year_of(evidence: Evidence) -> Optional[int]:
    for value in (evidence.publishedAt, evidence.provenance.get("publishedAt") if isinstance(evidence.provenance, dict) else None):
        if value:
            match = re.search(r"((?:19|20)\d{2})", str(value))
            if match:
                return int(match.group(1))
    return None


def _doi_or_arxiv(evidence: Evidence) -> dict[str, str]:
    text = " ".join([
        str(evidence.sourceUrl or ""),
        str((evidence.provenance or {}).get("title") or "") if isinstance(evidence.provenance, dict) else "",
    ])
    doi = re.search(r"(10\.\d{4,9}/[^\s?#]+)", text, re.I)
    arxiv = re.search(r"arxiv[:/ ]?\s*(\d{4}\.\d{4,5})", text, re.I)
    return {"doi": doi.group(1).rstrip(").,;") if doi else "", "arxiv": arxiv.group(1) if arxiv else ""}


def _record_key(record: dict[str, Any]) -> str:
    if record.get("doi"):
        return "doi:" + record["doi"].lower()
    if record.get("arxivId"):
        return "arxiv:" + record["arxivId"]
    title = re.sub(r"[^a-z0-9]+", " ", str(record.get("title") or "").lower()).strip()
    return "title:" + (title or str(record.get("evidenceId") or ""))


def screen_evidence(evidence: list[Evidence], protocol: dict[str, Any]) -> dict[str, Any]:
    """Deterministic dedupe + date-window screening with named reasons."""
    from_year, to_year = protocol.get("dateFrom"), protocol.get("dateTo")
    seen: set[str] = set()
    records: list[dict[str, Any]] = []
    included: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for ev in evidence or []:
        ids = _doi_or_arxiv(ev)
        title = _clean((ev.provenance or {}).get("title") if isinstance(ev.provenance, dict) else "", 300)
        year = _year_of(ev)
        record = {
            "evidenceId": ev.evidenceId,
            "title": title or "Untitled source",
            "url": ev.sourceUrl,
            "sourceType": getattr(ev.sourceType, "value", ev.sourceType),
            "year": year,
            "doi": ids["doi"],
            "arxivId": ids["arxiv"],
            "decision": "included",
            "reason": "passed screening",
        }
        key = _record_key(record)
        if key in seen:
            record.update({"decision": "excluded", "reason": "duplicate record"})
            excluded.append(record)
        elif from_year is not None and (year is None or year < int(from_year)):
            record.update({"decision": "excluded", "reason": "outside the publication window"})
            excluded.append(record)
        elif to_year is not None and (year is None or year > int(to_year)):
            record.update({"decision": "excluded", "reason": "outside the publication window"})
            excluded.append(record)
        else:
            seen.add(key)
            included.append(record)
        records.append(record)
    return {
        "protocolHash": protocol.get("protocolHash"),
        "retrieved": len(records),
        "deduped": len({_record_key(r) for r in records}),
        "included": len(included),
        "excluded": len(excluded),
        "records": records[:200],
        "exclusionReasons": {
            reason: sum(1 for r in excluded if r["reason"] == reason)
            for reason in sorted({r["reason"] for r in excluded})
        },
    }


def extract_evidence_table(included_records: list[dict[str, Any]], evidence: list[Evidence]) -> list[dict[str, Any]]:
    by_id = {ev.evidenceId: ev for ev in evidence or []}
    rows: list[dict[str, Any]] = []
    for rec in included_records[:100]:
        ev = by_id.get(rec.get("evidenceId") or "")
        if ev is None:
            continue
        text = re.sub(r"\s+", " ", ev.rawText or "").strip()
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if len(s.strip()) >= 30]
        claim = sentences[0][:300] if sentences else "UNAVAILABLE"
        method_match = re.search(
            r"([^.]*\b(?:method|methods|we (?:use|used|propose|train|evaluate)|approach|experiment)\b[^.]*\.)",
            text, re.I,
        )
        method = method_match.group(1).strip()[:260] if method_match else "UNAVAILABLE"
        limitation_match = re.search(
            r"([^.]*\b(?:limitation|limitations|future work|we cannot|caveat)\b[^.]*\.)",
            text, re.I,
        )
        limitation = limitation_match.group(1).strip()[:260] if limitation_match else "UNAVAILABLE"
        locator = str((ev.provenance or {}).get("passages", [{}])[0].get("section") or ev.section or f"evidence:{ev.evidenceId}")
        rows.append({
            "evidenceId": ev.evidenceId,
            "title": rec.get("title"),
            "url": rec.get("url"),
            "year": rec.get("year"),
            "sourceType": rec.get("sourceType"),
            "claim": claim,
            "method": method,
            "limitation": limitation,
            "locator": locator,
            "extraction": "deterministic",
        })
    return rows


def build_lit_review_payload(evidence: list[Evidence], request: ResearchRequest) -> dict[str, Any]:
    protocol = build_literature_protocol(request.question, request)
    screening = screen_evidence(evidence, protocol)
    included = [r for r in screening["records"] if r["decision"] == "included"]
    table = extract_evidence_table(included, evidence)
    lookup = {r["evidenceId"]: r for r in screening["records"]}
    return {"protocol": protocol, "screening": screening, "evidenceTable": table}


def _protocol_markdown(protocol: dict[str, Any]) -> str:
    lines = [
        "## Review protocol",
        "",
        f"- Review question: {protocol.get('question')}",
        f"- Publication window: {protocol.get('dateFrom') or 'unspecified'} – {protocol.get('dateTo') or 'unspecified'}",
        "- Inclusion criteria: " + "; ".join(protocol.get("inclusionCriteria") or []),
        "- Exclusion criteria: " + "; ".join(protocol.get("exclusionCriteria") or []),
        "- Source tiers: " + ", ".join(protocol.get("sourceTiers") or []),
        f"- Protocol hash: `{protocol.get('protocolHash')}`",
        "",
    ]
    return "\n".join(lines)


def _screening_markdown(screening: dict[str, Any]) -> str:
    lines = [
        "## Screening ledger",
        "",
        f"- Retrieved: {screening.get('retrieved', 0)}",
        f"- Deduplicated: {screening.get('deduped', 0)}",
        f"- Included: {screening.get('included', 0)}",
        f"- Excluded: {screening.get('excluded', 0)}",
    ]
    reasons = screening.get("exclusionReasons") or {}
    if reasons:
        lines.append("- Exclusion reasons: " + "; ".join(f"{k}: {v}" for k, v in reasons.items()))
    lines.append("")
    return "\n".join(lines)


def _table_markdown(rows: list[dict[str, Any]]) -> str:
    lines = ["## Included papers — evidence table", ""]
    if not rows:
        lines.append("_No included papers with extractable evidence._")
        lines.append("")
        return "\n".join(lines)
    for row in rows:
        lines.append(f"- **{row.get('title')}** ({row.get('year') or 'year unavailable'}) — `{row.get('evidenceId')}`")
        lines.append(f"  - Claim: {row.get('claim')}")
        lines.append(f"  - Method: {row.get('method')}")
        lines.append(f"  - Limitation: {row.get('limitation')}")
        lines.append(f"  - Locator: {row.get('locator')} — {row.get('url')}")
    lines.append("")
    return "\n".join(lines)


async def apply_lit_review(engine: Any, result: Any, request: ResearchRequest) -> Any:
    """Attach protocol/screening/evidence table to the result report and persist it."""
    payload = build_lit_review_payload(result.evidence, request)
    base = result.report
    if base is None:
        gaps = [ResearchGap(**g) for g in (result.gaps or []) if isinstance(g, dict) and g.get("kind") in {
            "unanswered_subquestion", "unresolved_conflict", "missing_primary", "missing_source_type", "freshness"
        }]
        report = build_deterministic_report(
            mandate=result.mandate, claims=result.claims, conflicts=result.conflicts,
            coverage=result.coverage, citations=result.citations, notes=[],
            gaps=gaps, snapshot_id=result.snapshotId,
            version=1, report_id=f"{result.researchId}_lit_report_v1",
        ).model_dump()
    else:
        report = dict(base)
    sections = list(report.get("sections") or [])
    sections.extend([
        {"heading": "Review protocol", "paragraphs": [_protocol_markdown(payload["protocol"]).split("\n", 1)[1].strip()],
         "claimIds": [], "evidenceIds": [], "citationIds": []},
        {"heading": "Screening ledger", "paragraphs": [_screening_markdown(payload["screening"]).split("\n", 1)[1].strip()],
         "claimIds": [], "evidenceIds": [r["evidenceId"] for r in payload["screening"]["records"] if r.get("decision") == "included"][:50], "citationIds": []},
        {"heading": "Included papers — evidence table", "paragraphs": [
            f"{r['title']} ({r.get('year') or 'year unavailable'}): {r['claim']} [method: {r['method']}; limitation: {r['limitation']}; locator: {r['locator']}]"
            for r in payload["evidenceTable"]
        ] or ["No included papers with extractable evidence."],
         "claimIds": [], "evidenceIds": [r["evidenceId"] for r in payload["evidenceTable"]], "citationIds": []},
    ])
    report["sections"] = sections
    report["literatureReview"] = payload
    report["validation"] = {**(report.get("validation") or {}), "literatureReview": {
        "protocolHash": payload["protocol"]["protocolHash"],
        "screening": {k: payload["screening"][k] for k in ("retrieved", "deduped", "included", "excluded")},
        "tableRows": len(payload["evidenceTable"]),
    }}
    # Recompute content hash and render markdown through the report model.
    import json

    canonical = json.dumps({k: v for k, v in report.items() if k not in ("contentHash", "createdAt", "validation")},
                           sort_keys=True, default=str, separators=(",", ":"))
    report["contentHash"] = "rh_" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]
    report["validation"]["markdown"] = render_report_markdown(ResearchReport(**report))
    result.report = report
    if engine is not None and getattr(engine, "_store", None) is not None:
        try:
            engine._store.save_report(result.researchId, report)
        except Exception:  # noqa: BLE001 - persistence is best-effort
            pass
    return result


__all__ = [
    "apply_lit_review", "build_lit_review_payload", "build_literature_protocol",
    "extract_evidence_table", "screen_evidence",
]
