"""Extraction: fetch → normalize → segment → evidence (raw text preserved).

Python does not re-implement web transport or HTML/PDF parsing: those live in the
existing TS `web_fetch` capability (SSRF-hardened, cheerio HTML, PDF text
extraction, XBRL/JSON/text handling). This module calls that capability through
the `DataBridge`, normalizes the result into the engine's `Evidence` contract,
segments it, and computes a content hash + retrieval timestamp.

Two hard rules:

  * The raw extracted content is ALWAYS preserved. An LLM summary is never the
    only artifact.
  * Structured extraction NEVER guesses. A value that cannot be reliably
    extracted is NOT_FOUND; an ambiguous one is AMBIGUOUS — never a fabricated
    number.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from .web_contracts import Evidence, content_hash, evidence_id
from .web_security import get_boundary, assert_safe_url
from .web_sources import (
    classify_source_type,
    make_source,
    publisher_for,
    resolve_entity,
)

MAX_RAW_CHARS = 200_000


@dataclass
class FetchResult:
    ok: bool
    url: str
    text: str = ""
    title: Optional[str] = None
    status: str = "UNAVAILABLE"
    error: Optional[str] = None
    extraction: Optional[str] = None
    diagnostics: list[dict[str, Any]] = field(default_factory=list)
    contentHash: Optional[str] = None
    raw: dict[str, Any] = field(default_factory=dict)


async def fetch(url: str, *, bridge: Any, timeout_s: float = 20.0, prefer: str = "bridge") -> FetchResult:
    """Fetch a page through the existing SSRF-hardened bridge. Never fetches directly.

    `prefer="firecrawl"` routes an EXTRACTION request through the browser
    subsystem's Firecrawl extraction backend FIRST (when it is configured and
    available), falling back to the bridge. Firecrawl is never used for an
    interactive request — this path is extraction only.
    """
    safe, reason = _safe(url)
    if not safe:
        return FetchResult(ok=False, url=url, error=f"url rejected: {reason}", status="ERROR")
    firecrawl_result: Optional[FetchResult] = None
    if prefer in ("firecrawl", "firecrawl_self_hosted"):
        firecrawl_result = await _fetch_firecrawl(url, bridge=bridge, timeout_s=timeout_s)
        if firecrawl_result is not None and firecrawl_result.ok:
            return firecrawl_result
    if bridge is None:
        # No bridge available: surface the Firecrawl failure (if any), else the
        # honest "bridge not configured".
        return firecrawl_result or FetchResult(ok=False, url=url, error="data bridge not configured", status="UNAVAILABLE")
    try:
        payload = await bridge.fetch("web_fetch", {"url": url})
    except Exception as exc:  # noqa: BLE001 - a fetch error is an unavailable answer
        return firecrawl_result or FetchResult(ok=False, url=url, error=str(exc), status="ERROR")
    if payload.get("status") != "OK":
        return FetchResult(
            ok=False,
            url=url,
            status=payload.get("status", "UNAVAILABLE"),
            error=payload.get("error") or "page could not be retrieved",
            diagnostics=list(payload.get("diagnostics") or []),
        )
    text = str(payload.get("text") or "")
    return FetchResult(
        ok=bool(text.strip()),
        url=payload.get("url") or url,
        text=text[:MAX_RAW_CHARS],
        title=payload.get("title"),
        status="OK",
        extraction=payload.get("extraction"),
        diagnostics=list(payload.get("diagnostics") or []),
        contentHash=content_hash(text),
        raw=payload,
    )


async def _fetch_firecrawl(url: str, *, bridge: Any = None, timeout_s: float) -> Optional[FetchResult]:
    """Try the Firecrawl extraction backend (cloud provider first, then the FREE
    self-hosted v2 backend via DataBridge).

    Strictly extraction-only, never used for interactive fetches. Returns None
    when neither backend is configured/available so `fetch()` falls back cleanly
    to the built-in `web_fetch`.
    """
    provider_result: Optional[FetchResult] = None
    try:
        from ..browser.providers.optional import FirecrawlProvider  # noqa: PLC0415

        provider = FirecrawlProvider()
        availability = provider.availability() if hasattr(provider, "availability") else {}
        if isinstance(availability, dict) and availability.get("available"):
            outcome = await provider.extract(url, timeout_s=timeout_s)
            if isinstance(outcome, dict) and outcome.get("ok"):
                text = str(outcome.get("text") or "")
                if text.strip():
                    provider_result = FetchResult(
                        ok=True,
                        url=str(outcome.get("url") or url),
                        text=text[:MAX_RAW_CHARS],
                        title=outcome.get("title"),
                        status=str(outcome.get("status") or "OK"),
                        extraction=str(outcome.get("extraction") or "firecrawl"),
                        contentHash=content_hash(text),
                        raw=outcome,
                    )
    except Exception:  # noqa: BLE001 - a missing/failed provider falls back to the bridge
        provider_result = None
    if provider_result is not None:
        return provider_result
    if bridge is None:
        return None
    try:
        outcome = await bridge.fetch(
            "firecrawl_self_hosted_scrape",
            {"url": url, "formats": ["markdown"]},
        )
    except Exception:  # noqa: BLE001 - a missing/failed backend falls back to web_fetch
        return None
    if not isinstance(outcome, dict) or outcome.get("status") != "OK":
        return None
    text = str(outcome.get("text") or "")
    if not text.strip():
        return None
    return FetchResult(
        ok=True,
        url=str(outcome.get("url") or url),
        text=text[:MAX_RAW_CHARS],
        title=outcome.get("title"),
        status="OK",
        extraction="firecrawl_self_hosted",
        contentHash=content_hash(text),
        raw=outcome,
    )


def _safe(url: str) -> tuple[bool, Optional[str]]:
    try:
        from .web_security import validate_url

        return validate_url(url)
    except Exception:  # noqa: BLE001
        return True, None


def fetch_to_evidence(result: FetchResult, *, entity_hint: Optional[str] = None, published_at: Optional[str] = None) -> Optional[Evidence]:
    """Convert a successful fetch into provenance-carrying `Evidence`.

    The text is raw and UNTRUSTED. `knownAt` defaults to the publication time when
    known; otherwise it is left unset (a strict cutoff then excludes it).
    """
    if not result.ok or not result.text:
        return None
    source = make_source(result.url, title=result.title, published_at=published_at, content_hash_value=result.contentHash)
    entity = resolve_entity(entity_hint) if entity_hint else None
    return Evidence(
        evidenceId=evidence_id(source_url=result.url, raw_text=result.text),
        sourceId=source.sourceId,
        sourceUrl=result.url,
        sourceType=source.sourceType,
        publisher=source.publisher,
        entityId=(entity.entityId if entity else None),
        publishedAt=published_at,
        knownAt=published_at,
        retrievedAt=_now(),
        documentId=source.contentHash,
        rawText=result.text,
        contentHash=result.contentHash or content_hash(result.text),
        confidence=0.0,
        provenance={
            "title": result.title,
            "domain": source.domain,
            "extraction": result.extraction,
            "publisher": source.publisher,
        },
    )


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


# ── Page segmentation ──────────────────────────────────────────────────────────


@dataclass
class Segment:
    section: Optional[str]
    text: str
    kind: str = "paragraph"


_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")


def segment_markdown(text: str, *, max_segments: int = 200) -> list[Segment]:
    """Split extracted markdown/text into sections, preserving headings.

    The bridge's `web_fetch` returns readable text/markdown with headings; this
    preserves section structure so evidence can cite a section, and keeps tables
    (lines containing `|`) intact as `table` segments.
    """
    segments: list[Segment] = []
    current_section: Optional[str] = None
    buffer: list[str] = []
    in_table = False

    def flush(kind: str = "paragraph") -> None:
        nonlocal buffer
        chunk = "\n".join(buffer).strip()
        if chunk:
            segments.append(Segment(section=current_section, text=chunk, kind=kind))
        buffer = []

    for raw_line in (text or "").splitlines():
        line = raw_line.rstrip()
        heading = _HEADING_RE.match(line.strip())
        if heading:
            flush("table" if in_table else "paragraph")
            in_table = False
            current_section = heading.group(2).strip()
            continue
        is_table = line.strip().startswith("|")
        if in_table and not is_table:
            flush("table")
            in_table = False
        if is_table:
            in_table = True
        buffer.append(line)
        if len(segments) >= max_segments:
            break
    flush("table" if in_table else "paragraph")
    return segments[:max_segments]


# ── Structured extraction (deterministic; never guesses) ─────────────────────────

NOT_FOUND = "NOT_FOUND"
AMBIGUOUS = "AMBIGUOUS"


def extract_number(text: str, label: str) -> dict[str, Any]:
    """Extract a labelled number from text. NOT_FOUND / AMBIGUOUS, never a guess.

    Locates the label, then scans a bounded window after it for numbers with an
    optional scale word ("million"/"billion"/"%"). A bare 4-digit year ("fiscal
    2025") is a strong false positive, so scaled candidates are preferred; two
    distinct preferred values yield AMBIGUOUS.
    """
    if not text or not label:
        return {"status": NOT_FOUND, "value": None, "span": None}
    number_re = re.compile(r"(-?\$?\d[\d,]*\.?\d*)\s*(billion|million|thousand|bn|m|k|%)?", re.IGNORECASE)
    _scale = {"billion": 1e9, "bn": 1e9, "million": 1e6, "m": 1e6, "thousand": 1e3, "k": 1e3}
    found: list[dict[str, Any]] = []
    match_pos: Optional[int] = None
    label_re = re.compile(rf"(?<![a-z0-9]){re.escape(label)}(?![a-z0-9])", re.IGNORECASE)
    for label_match in label_re.finditer(text):
        tail = text[label_match.end() : label_match.end() + 120]
        # Prefer the same line/statement so a neighbouring metric's number is not
        # mistaken for this label's value; fall back to a short bounded window.
        window = re.split(r"[\n;]", tail)[0]
        for match in number_re.finditer(window):
            raw = match.group(1).replace(",", "").replace("$", "")
            try:
                value = float(raw)
            except ValueError:
                continue
            scale = (match.group(2) or "").lower()
            found.append({
                "value": value * _scale.get(scale, 1.0),
                "span": match.group(0).strip(),
                "scale": scale or None,
                "offset": label_match.start(),
            })
        if found:
            match_pos = label_match.start()
            break
    if not found:
        return {"status": NOT_FOUND, "value": None, "span": None}
    scaled = [f for f in found if f["scale"]]
    pool = scaled or found
    unique = {round(f["value"], 6) for f in pool}
    if len(unique) > 1:
        return {"status": AMBIGUOUS, "value": None, "candidates": pool[:5], "span": None}
    return {
        "status": "OK",
        "value": pool[0]["value"],
        "span": pool[0]["span"],
        "scale": pool[0]["scale"],
        "offset": match_pos if match_pos is not None else pool[0]["offset"],
    }


def structured_extract(schema: dict[str, list[str]], text: str) -> dict[str, Any]:
    """Extract a caller-specified schema (field → label aliases) from text.

    Returns, per field, either a value with its source span or `NOT_FOUND`/
    `AMBIGUOUS`. A schema entry may be a plain string label or a list of aliases.
    """
    out: dict[str, Any] = {}
    for field_name, labels in (schema or {}).items():
        aliases = labels if isinstance(labels, list) else [labels]
        best: Optional[dict[str, Any]] = None
        for alias in aliases:
            result = extract_number(text, alias)
            if result.get("status") == "OK":
                best = {**result, "label": alias}
                break
            if result.get("status") == AMBIGUOUS and best is None:
                best = {**result, "label": alias}
        out[field_name] = best or {"status": NOT_FOUND, "value": None, "span": None}
    return out


def wrap_untrusted_for_model(text: str, *, source: str) -> str:
    """Wrap extracted text through the untrusted-content boundary for a model."""
    return get_boundary().wrap(text, source=source)


# ── Period detection for deterministic enrichment ───────────────────────────────

# Metric label families the engine can recognize in a financial page. The value
# is a list of label aliases; the first unambiguous hit wins.
FINANCIAL_METRIC_LABELS: dict[str, list[str]] = {
    "revenue": ["revenue", "total revenue", "net revenue", "net sales", "top line"],
    "netIncome": ["net income", "net earnings", "net profit"],
    "eps": ["diluted eps", "earnings per share", "eps"],
    "grossMargin": ["gross margin"],
    "operatingMargin": ["operating margin"],
    "freeCashFlow": ["free cash flow", "fcf"],
    "operatingIncome": ["operating income", "operating profit"],
    "ebitda": ["adjusted ebitda", "ebitda"],
    "netMargin": ["net margin", "profit margin"],
    "grossProfit": ["gross profit"],
    "operatingCashFlow": ["operating cash flow", "cash from operations"],
    "marketCap": ["market cap", "market capitalization"],
    "totalDebt": ["total debt", "long-term debt"],
    "cashAndEquivalents": ["cash and cash equivalents", "cash and equivalents"],
}

_QUARTER_RE = re.compile(
    r"\b(?:FY\s*)?((?:19|20)\d{2})\s*[-/ ]?\s*Q([1-4])\b|\bQ([1-4])\s*(?:FY\s*)?((?:19|20)\d{2})\b",
    re.IGNORECASE,
)
_FY_YEAR_RE = re.compile(r"\b(?:fiscal(?:\s+year)?|fy)\s*((?:19|20)\d{2})\b", re.IGNORECASE)
_BARE_YEAR_RE = re.compile(r"(?<!© )(?<!copyright )\b((?:19|20)\d{2})\b", re.IGNORECASE)
_COPYRIGHT_RE = re.compile(r"(?:©|copyright)\s*(?:\(c\)\s*)?(?:19|20)\d{2}", re.IGNORECASE)


def _format_quarter(match: re.Match[str]) -> str:
    if match.group(1):
        return f"FY{match.group(1)}-Q{match.group(2)}"
    return f"FY{match.group(4)}-Q{match.group(3)}"


def _nearest_period(segment: str, *, anchor: Optional[int] = None, allow_bare_year: bool = True) -> Optional[str]:
    """Return the highest-specificity period in `segment`, closest to `anchor`."""
    if not segment:
        return None
    cleaned = _COPYRIGHT_RE.sub(lambda m: " " * len(m.group(0)), segment)
    for pattern, fmt in (
        (_QUARTER_RE, _format_quarter),
        (_FY_YEAR_RE, lambda m: f"FY{m.group(1)}"),
        *(((_BARE_YEAR_RE, lambda m: f"FY{m.group(1)}"),) if allow_bare_year else ()),
    ):
        matches = list(pattern.finditer(cleaned))
        if not matches:
            continue
        if anchor is None or len(matches) == 1:
            return fmt(matches[0])
        best = min(matches, key=lambda m: abs(((m.start() + m.end()) // 2) - anchor))
        return fmt(best)
    return None


def detect_period(text: str, *, anchor: Optional[int] = None, window: int = 240) -> Optional[str]:
    """Detect the fiscal period label stated in `text`, preferring local context.

    When `anchor` (character offset of a matched metric) is supplied:
      1. checks the same line containing `anchor` first;
      2. checks a bounded local window around `anchor`, picking the closest
         quarter/FY/year match;
      3. falls back to explicit FY/quarter markers in the full document (and
         only uses a bare 4-digit year globally on short texts <= 600 chars so a
         distant header or copyright year is never misbound to a metric).
    """
    if not text:
        return None
    if anchor is not None and 0 <= anchor <= len(text):
        line_start = text.rfind("\n", 0, anchor) + 1
        line_end = text.find("\n", anchor)
        if line_end < 0:
            line_end = len(text)
        same_line = _nearest_period(text[line_start:line_end], anchor=anchor - line_start)
        if same_line:
            return same_line
        win_start = max(0, anchor - window)
        win_end = min(len(text), anchor + window)
        local = _nearest_period(text[win_start:win_end], anchor=anchor - win_start)
        if local:
            return local
        return _nearest_period(text, anchor=anchor, allow_bare_year=len(text) <= 600)
    return _nearest_period(text)


def enrich_structured(text: str) -> Optional[dict[str, Any]]:
    """Extract the first unambiguous financial metric from a page, with its span.

    Returns `{metric, value, unit, span, period}` or None. Never guesses: an
    ambiguous or absent metric yields None. Period detection is anchored locally
    to the matched metric so distant years are not misbound.
    """
    extracted = structured_extract(FINANCIAL_METRIC_LABELS, text or "")
    for metric, value in extracted.items():
        if value.get("status") == "OK":
            return {
                "metric": metric,
                "value": value["value"],
                "unit": value.get("scale"),
                "span": value.get("span"),
                "period": detect_period(text or "", anchor=value.get("offset")),
            }
    return None


__all__ = [
    "FetchResult",
    "fetch",
    "fetch_to_evidence",
    "Segment",
    "segment_markdown",
    "NOT_FOUND",
    "AMBIGUOUS",
    "extract_number",
    "structured_extract",
    "wrap_untrusted_for_model",
    "MAX_RAW_CHARS",
]
