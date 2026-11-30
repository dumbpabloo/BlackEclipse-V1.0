"""C12: the non-loopback gate for public share links (W14).

A share token is a read capability, not an account. Beyond loopback it must not be
enough on its own: the operator declares the exact hosts allowed to serve public
shares (`HARNESS_SHARE_ALLOWED_HOSTS`) and the caller must be authenticated (the
front door's verified identity). Loopback keeps working with no extra config, so
the local-first default is unchanged.

Deny-by-default: an empty allowlist refuses every non-loopback request, an
unknown Host refuses, and a missing identity refuses with `SHARE_AUTH_REQUIRED`.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}


class ShareAccessError(Exception):
    def __init__(self, code: str, message: str, *, status: int = 403) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def _host_only(value: str) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    if text.startswith("["):  # [::1]:8765
        return text[1:].split("]", 1)[0]
    return text.rsplit(":", 1)[0] if text.count(":") == 1 else text


def allowed_hosts(raw: Optional[str]) -> set[str]:
    return {
        _host_only(item)
        for item in str(raw or "").split(",")
        if _host_only(item)
    }


def _client_host(request: Any) -> str:
    client = getattr(request, "client", None)
    return _host_only(getattr(client, "host", "") or "")


def _request_host(request: Any) -> str:
    headers = getattr(request, "headers", None) or {}
    try:
        return _host_only(headers.get("host") or "")
    except Exception:  # noqa: BLE001 - a missing header is handled as empty
        return ""


def authorize_public_share(
    request: Any,
    *,
    allowed: set[str],
    resolve_identity: Callable[[Any], Any],
) -> None:
    """Allow loopback, else require an allowlisted Host AND a verified identity."""
    peer = _client_host(request)
    if peer in LOOPBACK_HOSTS:
        return
    host = _request_host(request)
    if not allowed:
        raise ShareAccessError(
            "SHARE_HOST_NOT_ALLOWED",
            "public share links are loopback-only until HARNESS_SHARE_ALLOWED_HOSTS names a host",
        )
    if not host or host not in allowed:
        raise ShareAccessError(
            "SHARE_HOST_NOT_ALLOWED",
            f"host {host!r} is not in HARNESS_SHARE_ALLOWED_HOSTS",
        )
    try:
        identity = resolve_identity(request)
    except Exception:  # noqa: BLE001 - an identity failure is a refusal, not a pass
        identity = None
    if not str(getattr(identity, "user_id", "") or "").strip():
        raise ShareAccessError(
            "SHARE_AUTH_REQUIRED",
            "a public share beyond loopback requires a signed-in identity",
            status=401,
        )


__all__ = [
    "LOOPBACK_HOSTS",
    "ShareAccessError",
    "allowed_hosts",
    "authorize_public_share",
]
