"""4-Tier Paper, Trading Research & Math-Alpha Funnel (`paper_miner.py`).

Enables Eclipse to research academic papers, quantitative trading studies, and
mathematical alpha formulas using the fastest high-signal source first:

  * Tier 0 (0 ms, offline): Local Alpha Collection + Strategy Library + cache
  * Tier 1 (structured APIs): arXiv (`q-fin.*`, `stat.ML`) + OpenAlex (citation-ranked)
  * Tier 2 (targeted web): SSRN, working papers, quant research write-ups
  * Tier 3 (extraction): `PaperAlphaCard` -> feasibility gate (`UNAVAILABLE_INPUTS`)
    -> `IdeaComponent(source="paper")` ready for `combiner.py` and the 7-stage loop.

All parsers (`parse_arxiv_atom`, `parse_openalex_works`, `screen_paper_cards`,
`check_paper_feasibility`, `paper_card_to_component`) are 100% pure-stdlib and
deterministic. Live HTTP fetchers degrade gracefully to `UNAVAILABLE` offline.
"""

from __future__ import annotations

import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any, Iterable, Optional

from .combiner import IdeaComponent

_ARXIV_NS = {"atom": "http://www.w3.org/2005/Atom"}
_YEAR_RE = re.compile(r"((?:19|20)\d{2})")
_ARXIV_ID_RE = re.compile(r"(\d{4}\.\d{4,5})(?:v\d+)?$")


@dataclass(frozen=True)
class PaperAlphaCard:
    """Structured research paper / math-alpha candidate extracted for testing."""

    paper_id: str
    title: str
    year: Optional[int] = None
    authors: tuple[str, ...] = ()
    url: str = ""
    source_tier: str = "academic"  # local_collection | arxiv | openalex | web
    citations: Optional[int] = None
    intuition: str = ""
    formula: str = ""
    required_inputs: tuple[str, ...] = ("ohlcv",)
    asset_class: str = "equities"
    horizon: str = "daily"

    def to_dict(self) -> dict[str, Any]:
        return {
            "paperId": self.paper_id,
            "title": self.title,
            "year": self.year,
            "authors": list(self.authors),
            "url": self.url,
            "sourceTier": self.source_tier,
            "citations": self.citations,
            "intuition": self.intuition,
            "formula": self.formula,
            "requiredInputs": list(self.required_inputs),
            "assetClass": self.asset_class,
            "horizon": self.horizon,
        }


def _extract_year(raw: Any) -> Optional[int]:
    if raw is None:
        return None
    m = _YEAR_RE.search(str(raw))
    return int(m.group(1)) if m else None


def _clean_text(raw: Any, limit: int = 500) -> str:
    return " ".join(str(raw or "").split())[:limit]


def build_paper_search_queries(
    topic: str,
    *,
    regime: str = "",
    asset_class: str = "",
    as_of: Optional[str] = None,
) -> dict[str, Any]:
    """Build targeted Tier-1 (arXiv, OpenAlex) and Tier-2 (web) queries."""
    base = _clean_text(topic, 160)
    parts = [p for p in (base, _clean_text(regime, 40), _clean_text(asset_class, 40)) if p]
    combined = " ".join(parts) or "quantitative trading alpha"
    as_of_year = _extract_year(as_of)

    arxiv_query = (
        f"(cat:q-fin.TR OR cat:q-fin.PM OR cat:q-fin.ST OR cat:stat.ML) "
        f"AND all:({combined})"
    )
    openalex_filter = f"publication_year:<={as_of_year}" if as_of_year else ""
    web_queries = [
        f'"{base}" trading strategy alpha formula empirical paper SSRN',
        f"{combined} quantitative alpha mathematical model out-of-sample",
    ]
    return {
        "topic": base,
        "asOf": as_of,
        "asOfYear": as_of_year,
        "tier1": {
            "arxiv": {
                "query": arxiv_query,
                "url": (
                    "https://export.arxiv.org/api/query?"
                    + urllib.parse.urlencode({"search_query": arxiv_query, "start": 0, "max_results": 8})
                ),
            },
            "openalex": {
                "query": combined,
                "filter": openalex_filter,
                "url": (
                    "https://api.openalex.org/works?"
                    + urllib.parse.urlencode({
                        "search": combined,
                        "sort": "cited_by_count:desc",
                        "per-page": 8,
                        **({"filter": openalex_filter} if openalex_filter else {}),
                    })
                ),
            },
        },
        "tier2": {
            "webQueries": web_queries,
        },
    }


def parse_arxiv_atom(xml_text: str) -> list[PaperAlphaCard]:
    """Parse arXiv Atom XML response into `PaperAlphaCard` records (pure stdlib)."""
    text = str(xml_text or "").strip()
    if not text:
        return []
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return []
    cards: list[PaperAlphaCard] = []
    for entry in root.findall("atom:entry", _ARXIV_NS):
        raw_id = _clean_text(entry.findtext("atom:id", "", _ARXIV_NS), 300)
        m = _ARXIV_ID_RE.search(raw_id)
        paper_id = f"arxiv:{m.group(1)}" if m else f"url:{raw_id}"
        title = _clean_text(entry.findtext("atom:title", "", _ARXIV_NS), 300)
        summary = _clean_text(entry.findtext("atom:summary", "", _ARXIV_NS), 500)
        published = entry.findtext("atom:published", "", _ARXIV_NS)
        authors = tuple(
            _clean_text(a.findtext("atom:name", "", _ARXIV_NS), 80)
            for a in entry.findall("atom:author", _ARXIV_NS)
            if _clean_text(a.findtext("atom:name", "", _ARXIV_NS), 80)
        )[:8]
        if not title:
            continue
        cards.append(PaperAlphaCard(
            paper_id=paper_id,
            title=title,
            year=_extract_year(published),
            authors=authors,
            url=raw_id,
            source_tier="arxiv",
            intuition=summary,
        ))
    return cards


def _reconstruct_abstract(inv_index: Any) -> str:
    if not isinstance(inv_index, dict):
        return ""
    pairs: list[tuple[int, str]] = []
    for word, positions in inv_index.items():
        if not isinstance(positions, list):
            continue
        for pos in positions:
            if isinstance(pos, int):
                pairs.append((pos, str(word)))
    pairs.sort(key=lambda p: p[0])
    return _clean_text(" ".join(w for _, w in pairs), 500)


def parse_openalex_works(payload: dict[str, Any]) -> list[PaperAlphaCard]:
    """Parse OpenAlex `/works` JSON payload into `PaperAlphaCard` records."""
    if not isinstance(payload, dict):
        return []
    cards: list[PaperAlphaCard] = []
    for item in payload.get("results") or []:
        if not isinstance(item, dict):
            continue
        title = _clean_text(item.get("display_name") or item.get("title"), 300)
        if not title:
            continue
        doi_raw = str(item.get("doi") or "").strip()
        doi_clean = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", doi_raw, flags=re.I)
        paper_id = f"doi:{doi_clean.lower()}" if doi_clean else f"url:{item.get('id') or title[:40]}"
        authors = tuple(
            _clean_text((a.get("author") or {}).get("display_name"), 80)
            for a in (item.get("authorships") or [])[:8]
            if isinstance(a, dict) and (a.get("author") or {}).get("display_name")
        )
        cites = item.get("cited_by_count")
        cards.append(PaperAlphaCard(
            paper_id=paper_id,
            title=title,
            year=_extract_year(item.get("publication_year") or item.get("publication_date")),
            authors=authors,
            url=doi_raw or str(item.get("id") or ""),
            source_tier="openalex",
            citations=int(cites) if isinstance(cites, (int, float)) else None,
            intuition=_reconstruct_abstract(item.get("abstract_inverted_index")),
        ))
    return cards


def _canonical_paper_key(card: PaperAlphaCard) -> str:
    pid = card.paper_id.strip().lower()
    if pid.startswith(("doi:", "arxiv:")):
        return pid
    norm_title = re.sub(r"[^a-z0-9]+", " ", card.title.lower()).strip()
    return f"title:{norm_title or pid}"


def screen_paper_cards(
    cards: Iterable[PaperAlphaCard],
    *,
    as_of: Optional[str] = None,
    min_year: Optional[int] = None,
    limit: int = 5,
) -> dict[str, Any]:
    """Deterministic dedupe + `as_of` point-in-time cutoff + citation ranking."""
    as_of_year = _extract_year(as_of)
    seen: set[str] = set()
    included: list[PaperAlphaCard] = []
    excluded: list[dict[str, Any]] = []

    for card in cards:
        key = _canonical_paper_key(card)
        if key in seen:
            excluded.append({"paperId": card.paper_id, "title": card.title, "reason": "duplicate paper"})
            continue
        if as_of_year is not None and card.year is not None and card.year > as_of_year:
            excluded.append({
                "paperId": card.paper_id,
                "title": card.title,
                "year": card.year,
                "reason": f"published after as_of ({as_of_year})",
            })
            continue
        if min_year is not None and (card.year is None or card.year < int(min_year)):
            excluded.append({
                "paperId": card.paper_id,
                "title": card.title,
                "year": card.year,
                "reason": f"older than min_year ({min_year})",
            })
            continue
        seen.add(key)
        included.append(card)

    included.sort(key=lambda c: (c.citations or 0, c.year or 0), reverse=True)
    kept = included[: max(1, int(limit))]
    return {
        "included": [c.to_dict() for c in kept],
        "includedCards": kept,
        "excluded": excluded,
        "asOfYear": as_of_year,
    }


def check_paper_feasibility(
    card: PaperAlphaCard,
    available_inputs: Iterable[str],
) -> dict[str, Any]:
    """Check whether required data inputs exist; never silently fake a proxy."""
    avail = {str(x).strip().lower() for x in available_inputs if str(x).strip()}
    missing = [
        req for req in card.required_inputs
        if str(req).strip().lower() not in avail
    ]
    if missing:
        return {
            "feasible": False,
            "status": "UNAVAILABLE_INPUTS",
            "missingInputs": missing,
            "reason": f"paper requires unavailable input(s): {', '.join(missing)}",
        }
    return {"feasible": True, "status": "OK", "missingInputs": []}


def paper_card_to_component(
    card: PaperAlphaCard,
    *,
    role: str = "signal",
    available_inputs: Optional[Iterable[str]] = None,
    returns: Optional[tuple[float, ...]] = None,
) -> dict[str, Any]:
    """Convert a feasible `PaperAlphaCard` into an `IdeaComponent(source='paper')`."""
    if available_inputs is not None:
        feas = check_paper_feasibility(card, available_inputs)
        if not feas["feasible"]:
            return {
                "status": "UNAVAILABLE_INPUTS",
                "paperId": card.paper_id,
                "missingInputs": feas["missingInputs"],
                "reason": feas["reason"],
                "component": None,
            }
    comp = IdeaComponent(
        id=f"paper:{card.paper_id}",
        role=role,
        source="paper",
        param_count=1,
        rule_count=1,
        returns=returns,
        metadata={
            "paperId": card.paper_id,
            "title": card.title,
            "year": card.year,
            "url": card.url,
            "formula": card.formula,
            "intuition": card.intuition,
            "citations": card.citations,
            "sourceTier": card.source_tier,
        },
    )
    return {"status": "OK", "paperId": card.paper_id, "component": comp}


async def fetch_arxiv_papers(query_url: str, *, timeout: float = 8.0) -> tuple[list[PaperAlphaCard], Optional[str]]:
    """Best-effort async fetch from arXiv Atom API; degrades cleanly when offline."""
    try:
        import httpx

        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(query_url)
            resp.raise_for_status()
            return parse_arxiv_atom(resp.text), None
    except Exception as exc:  # noqa: BLE001 - offline/network must never crash research
        return [], f"arXiv unavailable: {type(exc).__name__}"


async def fetch_openalex_papers(query_url: str, *, timeout: float = 8.0) -> tuple[list[PaperAlphaCard], Optional[str]]:
    """Best-effort async fetch from OpenAlex API; degrades cleanly when offline."""
    try:
        import httpx

        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(query_url)
            resp.raise_for_status()
            return parse_openalex_works(resp.json()), None
    except Exception as exc:  # noqa: BLE001 - offline/network must never crash research
        return [], f"OpenAlex unavailable: {type(exc).__name__}"


async def mine_research_papers(
    topic: str,
    *,
    regime: str = "",
    asset_class: str = "",
    as_of: Optional[str] = None,
    limit: int = 5,
    live: bool = False,
) -> dict[str, Any]:
    """Run the paper-mining plan (offline plan by default, or live Tier-1 fetch)."""
    plan = build_paper_search_queries(topic, regime=regime, asset_class=asset_class, as_of=as_of)
    if not live:
        return {
            "status": "PLAN_READY",
            "live": False,
            "plan": plan,
            "papers": [],
            "excluded": [],
            "warnings": [],
        }
    arxiv_cards, arxiv_err = await fetch_arxiv_papers(plan["tier1"]["arxiv"]["url"])
    oa_cards, oa_err = await fetch_openalex_papers(plan["tier1"]["openalex"]["url"])
    warnings = [w for w in (arxiv_err, oa_err) if w]
    screened = screen_paper_cards([*arxiv_cards, *oa_cards], as_of=as_of, limit=limit)
    status = "OK" if screened["included"] else ("UNAVAILABLE" if warnings else "EMPTY")
    return {
        "status": status,
        "live": True,
        "plan": plan,
        "papers": screened["included"],
        "excluded": screened["excluded"],
        "warnings": warnings,
    }


__all__ = [
    "PaperAlphaCard",
    "build_paper_search_queries",
    "check_paper_feasibility",
    "fetch_arxiv_papers",
    "fetch_openalex_papers",
    "mine_research_papers",
    "paper_card_to_component",
    "parse_arxiv_atom",
    "parse_openalex_works",
    "screen_paper_cards",
]
