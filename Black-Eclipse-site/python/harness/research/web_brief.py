"""Deterministic research brief + clarification questions (deep research F2).

A brief is a small, persisted scope contract derived ONLY from what the caller
supplied (question text, explicit request fields, userContext). Unstated fields
stay None / "unspecified" — never invented. Optional model extraction may add
non-authoritative hints elsewhere, but this module is pure and reproducible.
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from typing import Any, Optional

from .web_contracts import ResearchDepth, ResearchIntent, ResearchRequest
from .web_intent import classify_intent

_DELIVERABLES = ("answer", "brief", "report")


def _clean(value: Any, limit: int = 400) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _entities(question: str) -> list[str]:
    from .web_planner import extract_entity

    entity = _clean(extract_entity(question), 80)
    return [entity] if entity else []


def _time_window(question: str, request: ResearchRequest) -> Optional[str]:
    if request.pointInTime:
        return f"as of {request.pointInTime}"
    if request.freshness:
        return f"freshness {request.freshness}"
    match = re.search(r"\b(?:as of|in|during|for)\s+((?:19|20)\d{2}(?:[-/]\d{1,2})?)\b", question or "", re.I)
    if match:
        return match.group(1)
    year = re.search(r"\b((?:19|20)\d{2})\b", question or "")
    if year:
        return year.group(1)
    return None


def _deliverable(request: ResearchRequest, question: str) -> str:
    if request.reportMode and request.reportMode != "none":
        return "report"
    if re.search(r"\b(report|brief|memo|write[- ]up)\b", question or "", re.I):
        return "report"
    if request.depth in (ResearchDepth.DEEP, ResearchDepth.FINANCIAL, ResearchDepth.FORENSIC):
        return "report"
    return "answer"


def brief_hash(brief: dict[str, Any]) -> str:
    canonical = {k: v for k, v in brief.items() if k not in ("hash",)}
    raw = json.dumps(canonical, sort_keys=True, separators=(",", ":"), default=str)
    return "bh_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def derive_brief(
    question: str,
    request: Optional[ResearchRequest] = None,
    *,
    prior_context: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Derive a bounded research brief from caller-supplied scope only."""
    question = _clean(question, 4000)
    ctx = dict(prior_context or {})
    if request is not None:
        ctx = {**ctx, **(request.userContext or {})}
        explicit_brief = _clean(request.brief, 4000)
        fresh = _clean(request.freshness, 40)
        pit = _clean(request.pointInTime, 40)
        source_types = [getattr(s, "value", s) for s in (request.sourceTypes or [])]
        depth = request.depth.value
        intent = classify_intent(
            question,
            explicit_intent=request.intent,
            point_in_time=request.pointInTime or None,
        ).intent.value
        deliverable = _deliverable(request, question)
    else:
        explicit_brief = ""
        fresh = ""
        pit = ""
        source_types = []
        depth = ResearchDepth.STANDARD.value
        intent = classify_intent(question).intent.value
        deliverable = "report" if re.search(r"\b(report|brief|memo)\b", question, re.I) else "answer"

    brief: dict[str, Any] = {
        "question": question,
        "scope": explicit_brief or _clean(ctx.get("scope"), 800) or question,
        "entities": list(ctx.get("entities") or []) or _entities(question),
        "timeWindow": _time_window(question, request) if request is not None else None,
        "pointInTime": pit or (_clean(ctx.get("pointInTime"), 40) or None),
        "freshness": fresh or None,
        "deliverable": deliverable if deliverable in _DELIVERABLES else "answer",
        "intent": intent,
        "depth": depth,
        "sourceRequirements": source_types,
        "constraints": [
            _clean(c, 200) for c in (ctx.get("constraints") or []) if _clean(c, 200)
        ][:8],
        "openQuestions": [],
        "version": int(ctx.get("version") or 1),
        "hash": "",
        "derivedAt": date.today().isoformat(),
    }
    brief["openQuestions"] = clarity_questions(brief, question)
    brief["hash"] = brief_hash(brief)
    return brief


def clarity_questions(brief: dict[str, Any], question: str = "") -> list[str]:
    """Deterministic ambiguity checks, at most 3 focused questions.

    Only asks about scope dimensions the caller did NOT supply. This never blocks
    execution; callers may start immediately with the current brief.
    """
    questions: list[str] = []
    q = question or str(brief.get("question") or "")
    low = q.lower()
    has_time = bool(brief.get("pointInTime") or brief.get("timeWindow") or brief.get("freshness"))
    time_sensitive = any(
        w in low for w in ("latest", "current", "recent", "today", "news", "valuation", "price", "as of", "fiscal", "202")
    )
    if time_sensitive and not has_time:
        questions.append("What time window or as-of date should the research cover?")
    if any(w in low for w in ("compare", "versus", " vs ", "better than", "difference between")) and len(
        brief.get("entities") or []
    ) <= 1:
        questions.append("Which specific alternatives or companies should be compared?")
    if not brief.get("sourceRequirements") and any(
        w in low for w in ("official", "filing", "primary", "regulation", "legal")
    ):
        questions.append("Must the answer rely only on official/primary sources?")
    if brief.get("deliverable") == "report" and not (brief.get("constraints") or []):
        questions.append("What format or level of detail do you need for the report?")
    return questions[:3]


def apply_brief_answers(
    brief: dict[str, Any], answers: dict[str, Any] | str
) -> dict[str, Any]:
    """Create an updated immutable brief version from clarify answers."""
    updated = dict(brief)
    structured = answers if isinstance(answers, dict) else {"scope": _clean(answers, 800)}
    updated["constraints"] = list(brief.get("constraints") or [])
    for key in ("scope", "deliverable", "pointInTime", "freshness"):
        value = structured.get(key)
        if value is not None and _clean(value):
            updated[key] = _clean(value, 800)
    if structured.get("entities"):
        updated["entities"] = [str(e) for e in structured["entities"] if str(e).strip()][:12]
    if structured.get("sourceRequirements"):
        updated["sourceRequirements"] = [
            str(s) for s in structured["sourceRequirements"] if str(s).strip()
        ][:12]
    if structured.get("constraints"):
        extra = structured["constraints"] if isinstance(structured["constraints"], list) else [structured["constraints"]]
        updated["constraints"] = (updated["constraints"] + [_clean(c, 200) for c in extra if _clean(c, 200)])[:8]
    updated["version"] = int(brief.get("version") or 1) + 1
    updated["question"] = brief.get("question", "")
    updated["openQuestions"] = clarity_questions(updated, updated["question"])
    updated["hash"] = brief_hash(updated)
    return updated


def brief_text(brief: dict[str, Any]) -> str:
    """A bounded one-line persisted representation for the mandate."""
    parts = [f"scope: {brief.get('scope') or brief.get('question', '')}"]
    if brief.get("entities"):
        parts.append("entities: " + ", ".join(str(e) for e in brief["entities"][:4]))
    if brief.get("timeWindow"):
        parts.append(f"time: {brief['timeWindow']}")
    if brief.get("deliverable"):
        parts.append(f"deliverable: {brief['deliverable']}")
    if brief.get("sourceRequirements"):
        parts.append("sources: " + ", ".join(str(s) for s in brief["sourceRequirements"][:6]))
    return _clean("; ".join(parts), 1500)


__all__ = [
    "apply_brief_answers",
    "brief_hash",
    "brief_text",
    "clarity_questions",
    "derive_brief",
]
