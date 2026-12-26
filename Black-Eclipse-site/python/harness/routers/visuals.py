"""FastAPI router for signed inline visuals, text sidecars, and viewer theme sync."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, PlainTextResponse, Response
from pydantic import BaseModel

from ..deps import require_operator
from ..visuals.store import get_visual_store
from ..visuals.validator import inject_visual_bootstrap

router = APIRouter(prefix="/visuals", tags=["visuals"])

# Offline, opaque-origin sandbox: inline scripts/styles still run, but the
# visual cannot fetch the network, load remote assets, frame pages, submit
# forms, or navigate the top-level app.
_SANDBOX_CSP = (
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; "
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: blob:; font-src data:; media-src data: blob:; "
    "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; "
    "object-src 'none'; base-uri 'none'; form-action 'none'"
)


class ViewerThemeBody(BaseModel):
    threadId: str = "default"
    appearance: str = "dark"


@router.post("/viewer-theme")
async def update_viewer_theme(
    body: ViewerThemeBody, _: bool = Depends(require_operator)
) -> dict[str, str]:
    store = get_visual_store()
    applied = store.set_viewer_theme(body.threadId, body.appearance)
    return {"threadId": body.threadId, "appearance": applied}


@router.get("/thread/{thread_id}/recent")
async def recent_thread_visuals(
    thread_id: str, _: bool = Depends(require_operator)
) -> dict[str, object]:
    store = get_visual_store()
    return {"visuals": store.recent_for_thread(thread_id)}


@router.get("/{visual_id}/refresh")
async def refresh_visual(
    visual_id: str, _: bool = Depends(require_operator)
) -> dict[str, object]:
    """Return a freshly signed reference for a still-stored visual."""
    ref = get_visual_store().refresh_ref(visual_id)
    if ref is None:
        raise HTTPException(status_code=404, detail="Visual not found")
    return {"visualRender": ref}


@router.get("/{visual_id}/text")
async def get_visual_text(
    visual_id: str,
    sig: str = Query(...),
    exp: int = Query(...),
) -> Response:
    store = get_visual_store()
    if not store.verify(visual_id, sig, exp):
        raise HTTPException(status_code=403, detail="Invalid or expired visual signature")
    text = store.read_text_sidecar(visual_id)
    if text is None:
        raise HTTPException(status_code=404, detail="Text sidecar not found")
    return PlainTextResponse(
        content=text,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.get("/{visual_id}")
async def get_visual(
    visual_id: str,
    request: Request,
    sig: str = Query(default=""),
    exp: int = Query(default=0),
    be_selection: int = Query(default=1, alias="be-selection"),
    be_fullscreen: int = Query(default=1, alias="be-fullscreen"),
) -> Response:
    store = get_visual_store()
    if not store.verify(visual_id, sig, exp):
        raise HTTPException(status_code=403, detail="Invalid or expired visual signature")
    record = store.get(visual_id)
    html = store.read_html(visual_id)
    if record is None or html is None:
        raise HTTPException(status_code=404, detail="Visual not found")

    is_mcp = record.provenance == "mcp_external"
    etag = f'"{record.etag}-s{be_selection}-f{be_fullscreen}"'
    if not is_mcp and request.headers.get("if-none-match") == etag:
        return Response(
            status_code=304,
            headers={
                "ETag": etag,
                "Cache-Control": "private, max-age=3600",
            },
        )

    appearance = store.get_viewer_theme(record.thread_id)
    wrapped = inject_visual_bootstrap(
        html,
        appearance=appearance,
        enable_selection=bool(be_selection),
        enable_fullscreen=bool(be_fullscreen),
    )
    return HTMLResponse(
        content=wrapped,
        headers={
            "Content-Type": "text/html; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "private, no-store" if is_mcp else "private, max-age=3600",
            "Content-Security-Policy": _SANDBOX_CSP,
            "ETag": etag,
        },
    )
