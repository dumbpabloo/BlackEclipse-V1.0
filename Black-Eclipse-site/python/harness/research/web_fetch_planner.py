"""Pre-fetch ranking and diversity for the web research engine.

Search results are pointers; fetching is expensive and bounded. This pure
planner picks the most useful pointers BEFORE fetching by combining the existing
source authority/ranking signals with query relevance, freshness, source-type
fit, canonical-URL dedupe, a per-domain cap and source-type diversity.
"""

from __future__ import annotations

import re
from typing import Any, Optional
from urllib.parse import urlsplit, urlunsplit

from .web_contracts import SourceType
from .web_sources import make_source, rank_source


def _domain(url: str) -> str:
    try:
        host = (urlsplit(url).hostname or "").lower()
        return host[4:] if host.startswith("www.") else host
    except ValueError:
        return ""


def _canonical(url: str) -> str:
    try:
        parts = urlsplit(url.strip())
        if parts.scheme not in ("http", "https") or not parts.netloc:
            return ""
        return urlunsplit((parts.scheme, parts.netloc.lower(), parts.path or "/", parts.query, ""))
    except ValueError:
        return ""


def _tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]{3,}", (text or "").lower())}


def _query_relevance(item: dict[str, Any], query: str) -> float:
    q = _tokens(query)
    if not q:
        return 0.5
    hay = _tokens(f"{item.get('title', '')} {item.get('snippet', '')}")
    overlap = len(q & hay) / max(1, len(q))
    return max(0.0, min(1.0, overlap))


def _source_type(item: dict[str, Any], domain: str) -> SourceType:
    raw = item.get("sourceType")
    if isinstance(raw, SourceType):
        return raw
    try:
        if raw:
            return SourceType(str(raw))
    except ValueError:
        pass
    source = make_source(item.get("url") or "", title=item.get("title"))
    del domain
    return source.sourceType


def score_candidate(
    item: dict[str, Any], *, research_type: str = "default",
    query: str = "", requested_types: Optional[list[SourceType]] = None,
    as_of: Optional[str] = None,
) -> dict[str, Any]:
    """Explainable pre-fetch score for one search result pointer."""
    url = str(item.get("url") or "")
    domain = _domain(url)
    source = make_source(
        url, title=item.get("title"),
        published_at=item.get("publishedAt"),
        content_hash_value=item.get("contentHash"),
    )
    relevance = max(
        _query_relevance(item, query),
        min(1.0, max(0.0, float(item.get("relevance") or 0.0))),
    )
    ranked = rank_source(
        source, research_type=research_type, relevance=relevance,
        published_at=item.get("publishedAt"), as_of=as_of,
    )
    type_match = 0.0
    requested = set(requested_types or [])
    if requested:
        type_match = 0.2 if source.sourceType in requested else 0.0
    # Slight boost for results that carry explicit publication metadata or a
    # higher provider rank (ranking=0 is best).
    provider_rank = item.get("ranking")
    rank_boost = 0.05 if isinstance(provider_rank, int) and provider_rank == 0 else 0.0
    score = round(min(1.0, float(ranked["score"]) + type_match + rank_boost), 4)
    return {
        "score": score,
        "domain": domain,
        "sourceType": source.sourceType.value,
        "components": {**ranked.get("components", {}), "typeMatch": type_match,
                       "providerRankBoost": rank_boost},
    }


def plan_fetches(
    results: list[dict[str, Any]],
    *,
    fetch_budget: int,
    research_type: str = "default",
    requested_types: Optional[list[SourceType]] = None,
    existing_urls: Optional[set[str]] = None,
    as_of: Optional[str] = None,
    domain_cap: int = 2,
    max_per_type: int = 8,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Dedupe, rank, diversify and bound fetch candidates.

    Returns `(selected, skipped)`; both carry a bounded `_fetchReason`/score so
    diagnostics can explain why a pointer was not fetched.
    """
    budget = max(0, int(fetch_budget))
    cap = max(1, int(domain_cap))
    seen_urls = {_canonical(u) for u in (existing_urls or set()) if _canonical(u)}
    scored: list[tuple[float, int, dict[str, Any], dict[str, Any], str]] = []
    skipped: list[dict[str, Any]] = []

    for idx, item in enumerate(results or []):
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        canonical = _canonical(url)
        if not canonical:
            skipped.append({"url": url, "reason": "invalid_url"})
            continue
        if canonical in seen_urls:
            skipped.append({"url": url, "reason": "duplicate_url"})
            continue
        seen_urls.add(canonical)
        query = str(item.get("query") or "")
        detail = score_candidate(
            item, research_type=research_type, query=query,
            requested_types=requested_types, as_of=as_of,
        )
        scored.append((detail["score"], idx, item, detail, canonical))

    scored.sort(key=lambda row: (-row[0], row[1]))
    selected: list[dict[str, Any]] = []
    domain_counts: dict[str, int] = {}
    type_counts: dict[str, int] = {}

    for score, idx, item, detail, canonical in scored:
        if len(selected) >= budget:
            skipped.append({"url": item.get("url"), "reason": "fetch_budget",
                            "score": score})
            continue
        domain = detail["domain"] or "unknown"
        stype = detail["sourceType"]
        if domain_counts.get(domain, 0) >= cap:
            skipped.append({"url": item.get("url"), "reason": "domain_cap",
                            "domain": domain, "score": score})
            continue
        if type_counts.get(stype, 0) >= max_per_type:
            skipped.append({"url": item.get("url"), "reason": "source_type_cap",
                            "sourceType": stype, "score": score})
            continue
        chosen = {
            **item,
            "url": canonical,
            "originalUrl": url_key if (url_key := item.get("url")) else canonical,
            "_fetchScore": score,
            "_fetchDomain": domain,
            "_fetchSourceType": stype,
            "_fetchRank": len(selected),
        }
        selected.append(chosen)
        domain_counts[domain] = domain_counts.get(domain, 0) + 1
        type_counts[stype] = type_counts.get(stype, 0) + 1
    return selected, skipped


__all__ = ["plan_fetches", "score_candidate"]
