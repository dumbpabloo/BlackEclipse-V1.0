"""Strategy venues — which languages Eclipse can actually run.

Pine was removed 2026-12-01; the remaining venues report their capability gap
honestly. This route survives because the gallery and agent still list venues.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from ..deps import require_operator

router = APIRouter(tags=["quant"])


@router.get("/quant/venues")
async def list_venues_route(_: bool = Depends(require_operator)) -> dict[str, Any]:
    """Every strategy language Eclipse knows, and whether it can run now."""
    from ..quant.venues import list_venues

    return {"venues": list_venues()}
