"""Citation-anchored deterministic research notes for multi-round synthesis.

Notes are DERIVED HINTS, never evidence and never Claims. Every note references
real `evidenceId`s and a passage locator; model notes (when enabled later) must
pass the same ID/injection validation. Raw evidence remains in EvidenceStore.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any, Optional

from .web_contracts import Evidence, ResearchNote, WebResearchMandate
from .web_extract import segment_markdown


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def _clean(text: Any, limit: int = 260) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    return value[:limit]


def _material_sentence(text: str, *, min_chars: int = 30, max_chars: int = 220) -> str:
    for chunk in re.split(r"(?<=[.!?])\s+", str(text or "").replace("\n", " ")):
        cleaned = chunk.strip()
        if len(cleaned) >= min_chars:
            return cleaned[:max_chars]
    return ""


def _suspicious(text: str) -> bool:
    try:
        from .web_security import get_boundary

        return bool(get_boundary().assess(text).suspicious)
    except Exception:  # noqa: BLE001 - a missing boundary never breaks notes
        return False


def _note(
    *, research_id: str, round_index: int, kind: str, text: str,
    evidence_ids: list[str], confidence: float, provenance: dict[str, Any],
) -> ResearchNote:
    raw = f"{research_id}|{round_index}|{kind}|{text}|{'|'.join(evidence_ids)}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    return ResearchNote(
        noteId=f"note_{digest}", researchId=research_id, roundIndex=round_index,
        kind=kind,  # type: ignore[arg-type]
        text=text, evidenceIds=evidence_ids, confidence=confidence,
        provenance=provenance, contentHash=f"h_{digest}", createdAt=_now(),
    )


def build_notes(
    evidence: list[Evidence], mandate: WebResearchMandate, *,
    round_index: int = 0, per_evidence: int = 2, max_notes: int = 40,
) -> list[ResearchNote]:
    """Deterministic bounded notes from fetched evidence + page segments.

    A page containing instruction-like text yields an UNCERTAINTY note only —
    never a finding. No model call is made here; deterministic provenance is
    recorded on every note.
    """
    out: list[ResearchNote] = []
    seen_text: set[str] = set()
    research_id = mandate.researchId
    for ev in evidence or []:
        if len(out) >= max_notes:
            break
        if _suspicious(ev.rawText):
            text = "Page contained instruction-like text; treated as untrusted data, not a finding."
            note = _note(
                research_id=research_id, round_index=round_index, kind="uncertainty",
                text=text, evidence_ids=[ev.evidenceId], confidence=0.0,
                provenance={"method": "deterministic", "reason": "injection_boundary",
                            "title": (ev.provenance or {}).get("title")},
            )
            if note.contentHash not in seen_text:
                seen_text.add(note.contentHash)
                out.append(note)
            continue

        # Structured extracted value first (deterministic, already verified as
        # extraction; still a note/hint, not a Claim).
        if ev.structuredValue is not None:
            metric = (ev.provenance or {}).get("metric") or "value"
            unit = f" {ev.unit}" if ev.unit else ""
            period = f" ({ev.period})" if ev.period else ""
            text = _clean(f"{metric}: {ev.structuredValue}{unit}{period}")
            if text:
                note = _note(
                    research_id=research_id, round_index=round_index, kind="finding",
                    text=text, evidence_ids=[ev.evidenceId], confidence=0.7,
                    provenance={"method": "deterministic", "kind": "structured",
                                "section": ev.section, "page": ev.page,
                                "title": (ev.provenance or {}).get("title")},
                )
                if note.contentHash not in seen_text:
                    seen_text.add(note.contentHash)
                    out.append(note)
            if len(out) >= max_notes:
                break
            if per_evidence <= 1:
                continue

        segments = segment_markdown(ev.rawText or "", max_segments=20)
        took = 0
        for index, segment in enumerate(segments):
            text = _material_sentence(segment.text)
            if not text:
                continue
            note = _note(
                research_id=research_id, round_index=round_index, kind="finding",
                text=text, evidence_ids=[ev.evidenceId], confidence=0.55,
                provenance={
                    "method": "deterministic", "kind": "passage",
                    "section": segment.section, "passageIndex": index,
                    "segmentKind": segment.kind,
                    "title": (ev.provenance or {}).get("title"),
                },
            )
            if note.contentHash in seen_text:
                continue
            seen_text.add(note.contentHash)
            out.append(note)
            took += 1
            if took >= max(1, per_evidence) or len(out) >= max_notes:
                break
    return out[:max_notes]


def note_to_dict(note: ResearchNote) -> dict[str, Any]:
    return note.model_dump()


__all__ = ["build_notes", "note_to_dict"]
