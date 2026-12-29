"""Citation-backed Paper / Filing -> HypothesisSpec extraction contract (Phase 6A).

Validates extracted factor/model candidates from parsed filings or research PDFs
(`document_intelligence/` or `research/alexandria_evidence.py`) into inert
`HypothesisSpec` drafts.

Grounding invariant:
  * Every extracted candidate MUST carry >= 1 `SourceCitation` whose `quote`
    actually appears (case-insensitive, whitespace-normalized) in the supplied
    source document text. Ungrounded candidates are rejected honestly rather
    than silently accepted.
  * Never auto-executes or promotes; callers stage drafts into `hypotheses/` or
    `research_mode/`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from ..hypotheses.schema import HypothesisSpec, validate_hypothesis_spec


@dataclass(frozen=True)
class SourcePassage:
    documentId: str
    text: str
    page: int | None = None


def _norm(text: str) -> str:
    return " ".join(str(text or "").lower().split())


def _is_citation_grounded(
    document_id: str,
    page: int | None,
    quote: str,
    passages: Sequence[SourcePassage],
) -> bool:
    q_norm = _norm(quote)
    if len(q_norm) < 8:
        return False
    for p in passages:
        if p.documentId != document_id:
            continue
        if page is not None and p.page is not None and p.page != page:
            continue
        if q_norm in _norm(p.text):
            return True
    return False


def validate_extracted_hypotheses(
    candidates: Sequence[Mapping[str, Any]],
    passages: Sequence[SourcePassage | Mapping[str, Any]],
) -> dict[str, Any]:
    """Validate and ground extracted candidates against source document passages."""
    norm_passages: list[SourcePassage] = []
    for p in passages:
        if isinstance(p, SourcePassage):
            norm_passages.append(p)
        elif isinstance(p, Mapping):
            raw_page = p.get("page")
            page_val: int | None = None
            if raw_page is not None and not isinstance(raw_page, bool):
                try:
                    parsed_page = int(raw_page)
                    page_val = parsed_page if parsed_page >= 1 else None
                except (TypeError, ValueError):
                    page_val = None
            doc_id = str(p.get("documentId") or "").strip()
            if not doc_id:
                continue
            norm_passages.append(
                SourcePassage(
                    documentId=doc_id,
                    text=str(p.get("text") or ""),
                    page=page_val,
                )
            )

    drafts: list[HypothesisSpec] = []
    rejected: list[dict[str, Any]] = []

    for idx, raw in enumerate(candidates):
        try:
            spec = validate_hypothesis_spec(raw)
        except ValueError as exc:
            rejected.append({"index": idx, "code": "INVALID_SCHEMA", "reason": str(exc)})
            continue

        if not spec.sourceCitations:
            rejected.append(
                {
                    "index": idx,
                    "title": spec.title,
                    "code": "MISSING_CITATION",
                    "reason": "extracted hypothesis must include at least one sourceCitation",
                }
            )
            continue

        ungrounded = [
            c.documentId
            for c in spec.sourceCitations
            if not _is_citation_grounded(c.documentId, c.page, c.quote, norm_passages)
        ]
        if ungrounded:
            rejected.append(
                {
                    "index": idx,
                    "title": spec.title,
                    "code": "UNGROUNDED_CITATION",
                    "reason": f"citation quote not found in source passage(s): {', '.join(ungrounded)}",
                }
            )
            continue

        drafts.append(spec)

    return {
        "drafts": drafts,
        "rejected": rejected,
        "acceptedCount": len(drafts),
        "rejectedCount": len(rejected),
    }


__all__ = ["SourcePassage", "validate_extracted_hypotheses"]
