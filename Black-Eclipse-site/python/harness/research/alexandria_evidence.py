"""Normalize Firecrawl Alexandria payloads into Evidence Engine artifacts.

Preserves all five timestamps, content hash, UNTRUSTED content wrapping,
upstream provider/capability attribution, and point-in-time admissibility via
`web_freshness.is_admissible_at`.
"""

from __future__ import annotations

import json
import time
from typing import Any, Optional

from .web_contracts import Evidence, SourceType, content_hash, evidence_id
from .web_freshness import is_admissible_at
from .web_security import get_boundary

MAX_EVIDENCE_CHARS = 200_000


def _source_type_for_provider(provider: str) -> SourceType:
    p = (provider or "").lower()
    if "sec" in p or "edgar" in p:
        return SourceType.OFFICIAL_FILING
    if "finra" in p:
        return SourceType.REGULATOR
    if "fred" in p or "bea" in p or "bls" in p:
        return SourceType.GOVERNMENT
    if "fiscal" in p or "eodhd" in p or "fmp" in p or "tiingo" in p:
        return SourceType.FINANCIAL_DATA
    return SourceType.FINANCIAL_DATA


def _iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _extract_timestamp(metadata: dict[str, Any], *keys: str) -> Optional[str]:
    for key in keys:
        val = metadata.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def to_evidence(
    payload: dict[str, Any],
    *,
    research_id: str = "alexandria",
    entity_id: Optional[str] = None,
    as_of: Optional[str] = None,
    metric: Optional[str] = None,
    period: Optional[str] = None,
) -> tuple[Optional[Evidence], Optional[str]]:
    """Convert one `alexandria_execute` result dict to an `Evidence` object.

    Returns `(evidence, rejection_reason)`. When `as_of` is supplied, strict
    point-in-time admissibility is enforced via `web_freshness.is_admissible_at`:
    records with `knownAt > as_of` or unknown `knownAt` fail closed.
    """
    if not isinstance(payload, dict) or payload.get("status") != "OK":
        return None, str(payload.get("error") if isinstance(payload, dict) else "invalid payload")

    provider = str(payload.get("provider") or "unknown").strip()
    capability = str(payload.get("capability") or "unknown").strip()
    metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
    content = payload.get("content")
    raw_text = (
        content
        if isinstance(content, str)
        else json.dumps(content, ensure_ascii=False, default=str)
    )
    if not raw_text.strip():
        return None, "Alexandria returned empty content"

    bounded_text = raw_text[:MAX_EVIDENCE_CHARS]
    wrapped_text = get_boundary().wrap(bounded_text, source=f"alexandria:{provider}/{capability}")

    retrieved_at = str(payload.get("retrievedAt") or _iso_now())
    published_at = _extract_timestamp(metadata, "publishedAt", "filingDate", "releaseDate", "date")
    updated_at = _extract_timestamp(metadata, "updatedAt", "revisedAt", "lastModified")
    effective_at = _extract_timestamp(metadata, "effectiveAt", "periodEnd", "reportDate") or period
    # Never fabricate knownAt from retrievedAt when a strict point-in-time check is requested.
    known_at = _extract_timestamp(metadata, "knownAt", "filingDate", "publishedAt", "releaseDate")

    source_url = (
        _extract_timestamp(metadata, "sourceUrl", "sourceURL", "url")
        or f"alexandria://{provider}/{capability}"
    )

    ev = Evidence(
        evidenceId=evidence_id(source_url=source_url, raw_text=bounded_text[:2000]),
        researchId=research_id,
        sourceId=f"alexandria:{provider}",
        sourceType=_source_type_for_provider(provider),
        sourceUrl=source_url,
        publisher=f"Firecrawl Alexandria ({provider})",
        entityId=entity_id,
        publishedAt=published_at,
        updatedAt=updated_at,
        effectiveAt=effective_at,
        knownAt=known_at,
        retrievedAt=retrieved_at,
        rawText=bounded_text,
        contentHash=content_hash(bounded_text),
        metric=metric,
        period=period or effective_at,
        confidence=0.9 if provider.lower() in ("sec", "sec-edgar", "edgar", "finra", "fred") else 0.8,
        provenance={
            "gateway": "alexandria",
            "provider": provider,
            "capability": capability,
            "billingMode": "cloud_credits",
            "creditsUsed": payload.get("creditsUsed"),
            "cached": bool(payload.get("cached")),
            "title": metadata.get("title") or f"{provider}/{capability}",
            "wrappedPreview": wrapped_text[:2000],
        },
        contentTrust="UNTRUSTED",
    )

    if as_of:
        ok, reason = is_admissible_at(ev, as_of)
        if not ok:
            return None, f"point-in-time rejected ({as_of}): {reason}"

    return ev, None


def record_evidence(
    evidence: Evidence,
    *,
    store: Any = None,
    sink: Any = None,
) -> None:
    """Persist evidence to EvidenceStore and register with SourceCollector (best-effort)."""
    if store is not None:
        try:
            store.save_evidence(evidence)
        except Exception:  # noqa: BLE001
            pass
    if sink is not None:
        try:
            tier = getattr(evidence.sourceType, "value", evidence.sourceType)
            prov = evidence.provenance if isinstance(evidence.provenance, dict) else {}
            sink.add_web_source(
                url=evidence.sourceUrl,
                title=prov.get("title"),
                source_type=str(tier),
                tier=str(tier),
                published_at=evidence.publishedAt,
                retrieved_at=evidence.retrievedAt,
                ok=True,
                evidence_id=evidence.evidenceId,
            )
        except Exception:  # noqa: BLE001
            pass


__all__ = ["to_evidence", "record_evidence", "MAX_EVIDENCE_CHARS"]
