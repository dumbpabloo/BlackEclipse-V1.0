"""Authorization-code + PKCE helpers for remote MCP OAuth (RFC 6749 / 7636).

Some hosted MCP servers — Robinhood's trading MCP is the motivating case — do
not implement the device grant (RFC 8628). They advertise only
`authorization_code` + `refresh_token`, with dynamic client registration. The
runtime previously assumed a device endpoint existed, so `Sign in` failed with
`mcp_oauth_device_unsupported` before a browser ever opened.

This module holds the pure steps (PKCE, registration, URL building, code
exchange) so the manager mixin can orchestrate them and tests can exercise them
offline. No token is ever returned to a caller other than the vault writer.

Endpoints come from the server's own metadata and are re-checked with the same
outbound-URL policy as the MCP endpoint: no http except loopback, no private
hosts, no embedded credentials.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import urlencode

from .oauth import OAuthError
from .ssrf import check_outbound_url

HttpPost = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]
HttpGet = Callable[[str], Awaitable[dict[str, Any]]]

_PKCE_VERIFIER_BYTES = 48  # 64 url-safe chars, inside the 43..128 bound
_MAX_SCOPE_CHARS = 512


def require_safe_endpoint(url: str, label: str) -> None:
    safe, reason = check_outbound_url(url)
    if not safe:
        raise OAuthError(f"{label} is not a safe endpoint: {reason}", code="mcp_oauth_endpoint_unsafe")


def pkce_pair() -> tuple[str, str]:
    """Return `(code_verifier, code_challenge)` using S256."""
    verifier = secrets.token_urlsafe(_PKCE_VERIFIER_BYTES)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def new_state() -> str:
    """An unguessable CSRF state value."""
    return secrets.token_urlsafe(32)


def build_authorization_url(
    authorization_endpoint: str,
    *,
    client_id: str,
    redirect_uri: str,
    state: str,
    code_challenge: str,
    scope: str = "",
    resource: str = "",
) -> str:
    """Build the browser authorization URL (PKCE S256, optional RFC 8707 resource)."""
    if not authorization_endpoint:
        raise OAuthError("authorization endpoint is missing", code="mcp_oauth_metadata_invalid")
    params: dict[str, str] = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    if scope:
        params["scope"] = scope[:_MAX_SCOPE_CHARS]
    if resource:
        params["resource"] = resource
    joiner = "&" if "?" in authorization_endpoint else "?"
    return f"{authorization_endpoint}{joiner}{urlencode(params)}"


async def register_client(
    registration_endpoint: str,
    *,
    redirect_uri: str,
    http_post: HttpPost,
    client_name: str = "BlackEclipse",
    scope: str = "",
) -> str:
    """Dynamic client registration (RFC 7591); returns the new `client_id`.

    Public clients only: `token_endpoint_auth_method: none`, authorization code
    with PKCE. No client secret is requested or stored.
    """
    require_safe_endpoint(registration_endpoint, "registration endpoint")
    body: dict[str, Any] = {
        "client_name": client_name,
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }
    if scope:
        body["scope"] = scope[:_MAX_SCOPE_CHARS]
    payload = await http_post(registration_endpoint, body)
    client_id = payload.get("client_id") if isinstance(payload, dict) else None
    if not client_id:
        raise OAuthError(
            "dynamic client registration did not return a client_id",
            code="mcp_oauth_registration_failed",
        )
    return str(client_id)


async def exchange_authorization_code(
    token_endpoint: str,
    *,
    code: str,
    redirect_uri: str,
    client_id: str,
    code_verifier: str,
    http_post: HttpPost,
    scope: str = "",
) -> dict[str, Any]:
    """Exchange an authorization code for tokens; never logs the response."""
    require_safe_endpoint(token_endpoint, "token endpoint")
    body: dict[str, Any] = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri,
        "client_id": client_id,
        "code_verifier": code_verifier,
    }
    if scope:
        body["scope"] = scope[:_MAX_SCOPE_CHARS]
    payload = await http_post(token_endpoint, body)
    if not isinstance(payload, dict) or not payload.get("access_token"):
        error = payload.get("error") if isinstance(payload, dict) else None
        raise OAuthError(
            f"authorization-code exchange failed: {error or 'no access token'}",
            code="mcp_oauth_token_failed",
        )
    return payload


def token_expiry_epoch(payload: dict[str, Any]) -> Optional[int]:
    """`expires_in` → absolute epoch seconds, or None when absent/invalid."""
    try:
        expires_in = payload.get("expires_in")
        if expires_in is None:
            return None
        import time

        return int(time.time()) + int(expires_in)
    except (TypeError, ValueError):
        return None


__all__ = [
    "require_safe_endpoint",
    "pkce_pair",
    "new_state",
    "build_authorization_url",
    "register_client",
    "exchange_authorization_code",
    "token_expiry_epoch",
]
