"""Read-only source-record browsing (operator-gated).

The SourceRecord table is written by the tool-execution seam; this router only
lists it. It never writes, repairs or enriches a record.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from ..deps import require_operator, service

router = APIRouter(tags=["provenance"], dependencies=[Depends(require_operator)])


def _store() -> Any:
    store = getattr(service, "source_records", None)
    if store is None:
        from ..provenance.records import SourceRecordStore  # noqa: PLC0415

        memory = getattr(service, "store", None)
        if memory is None:
            raise HTTPException(status_code=503, detail="the source-record store is unavailable")
        store = SourceRecordStore(memory)
        service.source_records = store
    return store


@router.get("/provenance/records")
async def list_records(
    threadId: Optional[str] = Query(default=None, max_length=200),
    runId: Optional[str] = Query(default=None, max_length=200),
    type: Optional[str] = Query(default=None, max_length=40),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    if not threadId and not runId:
        raise HTTPException(status_code=400, detail="threadId or runId is required")
    page = _store().list(
        thread_id=threadId or None,
        run_id=runId or None,
        source_type=type or None,
        limit=limit,
        offset=offset,
    )
    return {"success": True, **page}


@router.get("/provenance/records/count")
async def count_records(
    threadId: Optional[str] = Query(default=None, max_length=200),
    runId: Optional[str] = Query(default=None, max_length=200),
) -> dict[str, Any]:
    if not threadId and not runId:
        raise HTTPException(status_code=400, detail="threadId or runId is required")
    return {
        "success": True,
        "count": _store().count(thread_id=threadId or None, run_id=runId or None),
    }


__all__ = ["router"]
