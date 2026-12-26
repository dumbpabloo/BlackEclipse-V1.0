"""Share-link and comment routes (W14).

Management routes are operator-gated. The public read-only routes are OFF unless
`HARNESS_SHARE_LINKS=1`, and even then they resolve only an unexpired, unrevoked
token and stream the ONE artifact the token was minted for. No PII is returned.
"""

from __future__ import annotations

from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..sharing.service import (
    ShareError,
    ShareStore,
    comment_prompt,
    share_links_enabled,
)

router = APIRouter(tags=["sharing"])


class ShareCreateInput(BaseModel):
    artifactId: str
    ttlSeconds: Optional[int] = Field(default=7 * 24 * 3600, ge=60, le=30 * 24 * 3600)
    allowComments: bool = False


class CommentInput(BaseModel):
    body: str
    anchor: dict[str, Any]


class DeliverInput(BaseModel):
    kind: str
    externalChat: str


def _store() -> ShareStore:
    existing = getattr(service, "share_store", None)
    if existing is not None:
        return existing
    memory = getattr(service, "store", None)
    if memory is None:
        raise HTTPException(status_code=503, detail={"code": "SHARE_UNAVAILABLE", "message": "share storage is unavailable"})
    store = ShareStore(memory)
    service.share_store = store
    return store


def _owner(request: Request) -> str:
    from ..security.identity import resolve_identity

    identity = resolve_identity(request)
    return identity.user_id or "local"


def _raise(exc: Exception) -> None:
    if isinstance(exc, ShareError):
        status = 404 if exc.code in ("SHARE_NOT_FOUND", "SHARE_COMMENT_NOT_FOUND") else (
            410 if exc.code in ("SHARE_EXPIRED", "SHARE_REVOKED") else (
                429 if exc.code == "SHARE_RATE_LIMITED" else 422
            )
        )
        raise HTTPException(status_code=status, detail={"code": exc.code, "message": exc.message})
    raise HTTPException(status_code=500, detail={"code": "SHARE_ERROR", "message": str(exc)})


def _artifact_name(artifact_id: str, owner: str) -> str:
    artifacts = getattr(service, "artifacts", None)
    if artifacts is None:
        return ""
    try:
        return str(artifacts.get(artifact_id, owner_id=owner).name or "")
    except Exception:  # noqa: BLE001 - the link still works; the name is cosmetic
        return ""


def _require_public_access(request: Request) -> None:
    """C12: beyond loopback a share needs an allowlisted Host and an identity."""
    import os

    from ..security.identity import resolve_identity
    from ..sharing.access import ShareAccessError, allowed_hosts, authorize_public_share

    try:
        authorize_public_share(
            request,
            allowed=allowed_hosts(os.environ.get("HARNESS_SHARE_ALLOWED_HOSTS")),
            resolve_identity=resolve_identity,
        )
    except ShareAccessError as exc:
        raise HTTPException(status_code=exc.status, detail={
            "code": exc.code, "message": exc.message,
        }) from exc


def _require_shares_enabled() -> None:
    if not share_links_enabled():
        raise HTTPException(
            status_code=404,
            detail={"code": "SHARE_DISABLED", "message": "share links are disabled"},
        )


# ── management (operator) ────────────────────────────────────────────────────


@router.post("/shares")
def create_share(payload: ShareCreateInput, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    owner = _owner(request)
    store = _store()
    try:
        link, token = store.create(
            payload.artifactId,
            _artifact_name(payload.artifactId, owner),
            owner_id=owner,
            ttl_seconds=payload.ttlSeconds or 7 * 24 * 3600,
            allow_comments=payload.allowComments,
        )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    # The plaintext token is returned ONCE, at creation; it is stored hashed.
    return {"success": True, "share": link.to_public(), "token": token}


@router.get("/shares")
def list_shares(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    store = _store()
    links = store.list(owner_id=_owner(request))
    return {
        "success": True,
        "shares": [
            {
                **link.to_public(),
                "createdAt": link.created_at,
                "revokedAt": link.revoked_at,
                "lastAccessAt": link.last_access_at,
                "accessCount": link.access_count,
            }
            for link in links
        ],
    }


@router.post("/shares/{share_id}/revoke")
def revoke_share(share_id: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    store = _store()
    try:
        link = store.revoke(share_id, owner_id=_owner(request))
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "share": link.to_public(), "revokedAt": link.revoked_at}


@router.get("/shares/{share_id}/comments")
def list_comments(share_id: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    store = _store()
    try:
        store.get(share_id, owner_id=_owner(request))
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "comments": [comment.to_dict() for comment in store.comments(share_id)]}


@router.post("/shares/{share_id}/deliver")
async def deliver_share(
    share_id: str, payload: DeliverInput, request: Request, _: bool = Depends(require_operator)
) -> dict[str, Any]:
    """Send a FRESH share link to a configured channel.

    The token shown at creation is never stored, so delivery mints a new link for
    the same artifact (same comment policy, 7-day TTL) and sends its absolute URL.
    A loopback URL is refused: a link nobody outside can open is not delivered as
    if it were shareable.
    """
    import os

    owner = _owner(request)
    store = _store()
    try:
        source = store.get(share_id, owner_id=owner)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    base = (os.environ.get("HARNESS_SHARE_BASE_URL") or "").strip().rstrip("/")
    if not base.startswith(("https://", "http://127.0.0.1", "http://localhost")):
        raise HTTPException(status_code=422, detail={
            "code": "SHARE_BASE_URL_UNSET",
            "message": "set HARNESS_SHARE_BASE_URL to the address recipients can reach",
        })
    channels = getattr(service, "channels", None)
    if channels is None:
        try:
            from ..channels.bootstrap import channel_service  # noqa: PLC0415

            channels = channel_service(service)
        except Exception:  # noqa: BLE001
            channels = None
    if channels is None:
        raise HTTPException(status_code=503, detail={
            "code": "CHANNELS_UNAVAILABLE", "message": "the channel layer is unavailable",
        })
    try:
        link, token = store.create(
            source.artifact_id, source.artifact_name, owner_id=owner,
            ttl_seconds=7 * 24 * 3600, allow_comments=source.allow_comments,
        )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    url = f"{base}/share/{token}"
    text = (
        f"{source.artifact_name or 'Artifact'} - read-only share link\n{url}\n"
        f"Expires: {link.expires_at}"
    )
    try:
        result = await channels.send_outbound(payload.kind, payload.externalChat, text)
    except Exception as exc:  # noqa: BLE001 - a send failure is reported, not raised
        result = {"ok": False, "reason": str(exc)}
    return {
        "success": bool(result.get("ok")),
        "delivery": result,
        "share": link.to_public(),
        "url": url,
    }


@router.post("/shares/{share_id}/comments")
def add_owner_comment(
    share_id: str, payload: CommentInput, request: Request, _: bool = Depends(require_operator)
) -> dict[str, Any]:
    """Owner-facing comment add: the SAME validation as the public token route."""
    store = _store()
    try:
        link = store.get(share_id, owner_id=_owner(request))
        comment = store.add_comment_to_link(link, payload.body, anchor=payload.anchor)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "comment": comment.to_dict()}


@router.post("/shares/{share_id}/comments/{comment_id}/queue")
def queue_comment(
    share_id: str, comment_id: str, request: Request, _: bool = Depends(require_operator)
) -> dict[str, Any]:
    """Mark a comment as the ONE queued turn and return its prompt.

    The front door sends the prompt through the normal chat/run route; this route
    never starts a second run pipeline.
    """
    store = _store()
    try:
        link = store.get(share_id, owner_id=_owner(request))
        comment = next((c for c in store.comments(share_id) if c.id == comment_id), None)
        if comment is None:
            raise ShareError("SHARE_COMMENT_NOT_FOUND", "the comment does not exist")
        queued = store.mark_queued(comment_id, run_id=f"share:{share_id}:{comment_id}")
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {
        "success": True,
        "comment": queued.to_dict(),
        "prompt": comment_prompt(queued, link.artifact_name),
    }


# ── public read-only (disabled by default) ───────────────────────────────────


@router.get("/share/{token}")
def public_share(token: str, request: Request) -> dict[str, Any]:
    _require_shares_enabled()
    _require_public_access(request)
    store = _store()
    try:
        link = store.resolve(token)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    comments = store.comments(link.id) if link.allow_comments else []
    return {
        "success": True,
        "share": link.to_public(),
        "comments": [comment.to_dict() for comment in comments],
    }


@router.post("/share/{token}/comments")
def public_comment(token: str, payload: CommentInput, request: Request) -> dict[str, Any]:
    _require_shares_enabled()
    _require_public_access(request)
    store = _store()
    try:
        comment = store.add_comment(token, payload.body, anchor=payload.anchor)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "comment": comment.to_dict()}


@router.get("/share/{token}/download")
def public_download(token: str, _: bool = Depends(require_operator)) -> StreamingResponse:
    # Downloading bytes still requires the runtime's operator transport; a share
    # link is a review surface, not a second unauthenticated file server.
    _require_shares_enabled()
    store = _store()
    try:
        link = store.resolve(token)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    artifacts = getattr(service, "artifacts", None)
    if artifacts is None:
        raise HTTPException(status_code=503, detail={"code": "SHARE_UNAVAILABLE", "message": "artifact runtime unavailable"})
    try:
        handle, artifact = artifacts.open_content(link.artifact_id, owner_id=link.owner_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=404, detail={"code": "SHARE_ARTIFACT_MISSING", "message": str(exc)})
    name = artifact.original_name or artifact.name or "artifact"
    return StreamingResponse(
        handle,
        media_type=artifact.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename=\"{quote(name)}\"",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


# ── Anonymized research dataset exports (operator-gated) ────────────────────
@router.get("/share/research/datasets")
def list_research_datasets(_: bool = Depends(require_operator)) -> dict[str, Any]:
    from ..sharing.research_export import list_datasets

    return {"success": True, "datasets": list_datasets()}


@router.get("/share/research/schema/{dataset_name}")
def get_research_schema(dataset_name: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    from ..sharing.research_export import dataset_schema

    try:
        return dataset_schema(dataset_name)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "UNKNOWN_DATASET", "message": str(exc)})


@router.get("/share/research/export/{dataset_name}.json")
def export_research_json(
    dataset_name: str,
    start_at: Optional[str] = None,
    end_at: Optional[str] = None,
    market: Optional[str] = None,
    account_ids: Optional[str] = None,
    anonymize: bool = True,
    public_structure_only: bool = False,
    limit: int = 5000,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    from ..sharing.research_export import export_dataset

    ids = [x.strip() for x in (account_ids or "").split(",") if x.strip()] or None
    try:
        return export_dataset(
            dataset_name,
            start_at=start_at,
            end_at=end_at,
            market=market,
            account_ids=ids,
            anonymize=anonymize,
            public_structure_only=public_structure_only,
            limit=limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "UNKNOWN_DATASET", "message": str(exc)})


@router.get("/share/research/export/{dataset_name}.csv")
def export_research_csv(
    dataset_name: str,
    start_at: Optional[str] = None,
    end_at: Optional[str] = None,
    market: Optional[str] = None,
    account_ids: Optional[str] = None,
    anonymize: bool = True,
    public_structure_only: bool = False,
    limit: int = 5000,
    _: bool = Depends(require_operator),
):
    from fastapi.responses import PlainTextResponse
    from ..sharing.research_export import export_dataset_csv

    ids = [x.strip() for x in (account_ids or "").split(",") if x.strip()] or None
    try:
        csv_text = export_dataset_csv(
            dataset_name,
            start_at=start_at,
            end_at=end_at,
            market=market,
            account_ids=ids,
            anonymize=anonymize,
            public_structure_only=public_structure_only,
            limit=limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail={"code": "UNKNOWN_DATASET", "message": str(exc)})
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{quote(dataset_name)}.csv"'},
    )


__all__ = ["router"]
