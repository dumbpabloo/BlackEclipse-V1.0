"""OAuth login/logout mixin for `MCPManager`.

Two grants, selected from the server's own metadata:

  * **Device code (RFC 8628)** — used when the authorization server advertises a
    `device_authorization_endpoint`. Returns a user code immediately.
  * **Authorization code + PKCE** — used by servers that only support the browser
    redirect (Robinhood's trading MCP). Dynamic client registration when the
    server advertises a `registration_endpoint`; the code is received on a
    loopback listener and exchanged for tokens.

Both paths store the token only through the encrypted vault bridge; neither
returns a token value. `oauth_logout` clears credentials and disconnects.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import webbrowser
from typing import Any, Awaitable, Callable, Optional

from .oauth import OAuthError
from .oauth_authorization_code import (
    build_authorization_url,
    exchange_authorization_code,
    new_state,
    pkce_pair,
    register_client,
    token_expiry_epoch,
)
from .oauth_callback import LoopbackCallbackServer, parse_loopback_redirect
from .runtime import _ServerRuntime

DEFAULT_REDIRECT_URI = "http://127.0.0.1:8765/callback"

log = logging.getLogger("harness.mcp.oauth_flow")
DEFAULT_LOGIN_TIMEOUT_S = 180.0

BrowserOpener = Callable[[str], Awaitable[Any]]


class OAuthFlowMixin:
    async def oauth_login(
        self,
        server_id: str,
        *,
        client_id: Optional[str] = None,
        scope: str = "",
        endpoints: Optional[dict[str, str]] = None,
        timeout_s: float = DEFAULT_LOGIN_TIMEOUT_S,
        open_browser: Optional[BrowserOpener] = None,
    ) -> dict[str, Any]:
        """Run the best available OAuth grant and store the token in the vault.

        `endpoints` may inject `metadata`, `device`, `authorization`,
        `registration` and `token` URLs (used by offline tests). Without it the
        endpoints come from `/.well-known/oauth-authorization-server`.
        """
        rt = self._runtimes.get(server_id)
        if rt is None:
            return {"success": False, "reason": "server not found"}
        if self._bridge_fetch is None:
            return {"success": False, "reason": "vault bridge is unavailable"}

        auth = rt.config.auth if isinstance(rt.config.auth, dict) else {}
        scope = scope or str(auth.get("scope") or "")
        try:
            if endpoints and endpoints.get("device"):
                return await self._device_login(
                    server_id, endpoints=endpoints, client_id=client_id, scope=scope
                )
            metadata = await self._fetch_oauth_metadata(rt)
            if metadata.get("device_authorization_endpoint"):
                return await self._device_login(
                    server_id,
                    endpoints={
                        "metadata": self._metadata_url(rt),
                        "device": str(metadata["device_authorization_endpoint"]),
                        "token": str(metadata.get("token_endpoint") or ""),
                    },
                    client_id=client_id,
                    scope=scope,
                )
            if metadata.get("authorization_endpoint") and metadata.get("token_endpoint"):
                if endpoints:
                    metadata = {**metadata, **{k: v for k, v in endpoints.items() if v}}
                return await self._authorization_code_login(
                    server_id,
                    rt,
                    metadata=metadata,
                    client_id=client_id,
                    scope=scope,
                    timeout_s=timeout_s,
                    open_browser=open_browser,
                )
            raise OAuthError(
                "the server advertises neither a device nor an authorization-code grant",
                code="mcp_oauth_unsupported",
            )
        except OAuthError as exc:
            return {"success": False, "reason": str(exc), "code": exc.code}
        except Exception as exc:  # noqa: BLE001 - never surface a raw traceback to the UI
            log.debug("OAuth login failed", exc_info=True)
            return {"success": False, "reason": f"sign-in failed: {type(exc).__name__}", "code": "mcp_oauth_login_failed"}

    # ── device grant (RFC 8628) ────────────────────────────────────────────────

    async def _device_login(
        self,
        server_id: str,
        *,
        endpoints: dict[str, str],
        client_id: Optional[str],
        scope: str,
    ) -> dict[str, Any]:
        from .oauth import device_authorization_request, poll_device_token

        client_id = client_id or f"black-eclipse-{server_id}"
        device = await device_authorization_request(
            device_authorization_endpoint=endpoints["device"],
            client_id=client_id,
            scope=scope,
            http_post=self._oauth_http_post,
        )
        token = await poll_device_token(
            token_endpoint=endpoints["token"],
            client_id=client_id,
            device_code=device.device_code,
            interval=device.interval,
            expires_in=device.expires_in,
            http_post=self._oauth_http_post,
        )
        await self._store_token(
            server_id,
            access_token=token.get("access_token"),
            token_type=token.get("token_type"),
            refresh_token=token.get("refresh_token"),
            scope=token.get("scope") or scope,
            client_id=client_id,
            expires_at=token_expiry_epoch(token),
        )
        return {
            "success": True,
            "serverId": server_id,
            "mode": "device_code",
            "verificationUri": device.verification_uri,
            "userCode": device.user_code,
        }

    # ── authorization code + PKCE ──────────────────────────────────────────────

    async def _authorization_code_login(
        self,
        server_id: str,
        rt: _ServerRuntime,
        *,
        metadata: dict[str, Any],
        client_id: Optional[str],
        scope: str,
        timeout_s: float,
        open_browser: Optional[BrowserOpener],
    ) -> dict[str, Any]:
        auth = rt.config.auth if isinstance(rt.config.auth, dict) else {}
        redirect_uri_cfg = str(auth.get("redirectUri") or DEFAULT_REDIRECT_URI)
        host, port, path = parse_loopback_redirect(redirect_uri_cfg)

        server = LoopbackCallbackServer(host=host, port=port, path=path, timeout_s=timeout_s)
        try:
            await server.start()
        except OSError:
            # A busy default port is fine only when the client is registered
            # after binding (dynamic registration). A pre-registered client must
            # keep the exact redirect URI it was registered with.
            if auth.get("clientId") or client_id:
                raise OAuthError(
                    f"OAuth callback port {port} is unavailable; free it and retry",
                    code="mcp_oauth_callback_unavailable",
                )
            server = LoopbackCallbackServer(host=host, port=0, path=path, timeout_s=timeout_s)
            await server.start()

        try:
            redirect_uri = server.redirect_uri
            client_id = client_id or (str(auth.get("clientId")) if auth.get("clientId") else None)
            if not client_id:
                registration = str(metadata.get("registration_endpoint") or "")
                if not registration:
                    raise OAuthError(
                        "the server requires a client_id but advertises no registration endpoint",
                        code="mcp_oauth_registration_missing",
                    )
                client_id = await register_client(
                    registration,
                    redirect_uri=redirect_uri,
                    scope=scope,
                    http_post=self._oauth_http_post_json,
                )

            verifier, challenge = pkce_pair()
            state = new_state()
            authorization_url = build_authorization_url(
                str(metadata.get("authorization_endpoint") or ""),
                client_id=client_id,
                redirect_uri=redirect_uri,
                state=state,
                code_challenge=challenge,
                scope=scope,
                resource=str(rt.config.url or ""),
            )

            opener = open_browser or self._open_browser
            await opener(authorization_url)

            code, returned_state = await server.wait()
            if not returned_state or not secrets.compare_digest(returned_state, state):
                raise OAuthError(
                    "the OAuth callback state did not match the request",
                    code="mcp_oauth_state_mismatch",
                )

            token = await exchange_authorization_code(
                str(metadata.get("token_endpoint") or ""),
                code=code,
                redirect_uri=redirect_uri,
                client_id=client_id,
                code_verifier=verifier,
                scope=scope,
                http_post=self._oauth_http_post,
            )
            await self._store_token(
                server_id,
                access_token=token.get("access_token"),
                token_type=token.get("token_type"),
                refresh_token=token.get("refresh_token"),
                scope=token.get("scope") or scope,
                client_id=client_id,
                expires_at=token_expiry_epoch(token),
            )
            return {
                "success": True,
                "serverId": server_id,
                "mode": "authorization_code",
                "authorizationUrl": authorization_url,
                "verificationUri": str(metadata.get("authorization_endpoint") or ""),
            }
        finally:
            await server.close()

    async def _store_token(
        self,
        server_id: str,
        *,
        access_token: Any,
        token_type: Any,
        refresh_token: Any,
        scope: Any,
        client_id: str,
        expires_at: Optional[int],
    ) -> None:
        if not access_token:
            raise OAuthError("the token response was missing an access token", code="mcp_oauth_token_failed")
        await self._bridge_fetch("mcp_oauth_token_set", {
            "serverId": server_id,
            "accessToken": access_token,
            "tokenType": token_type,
            "refreshToken": refresh_token,
            "scope": scope,
            "clientId": client_id,
            "expiresAt": expires_at,
        })

    # ── discovery + transport ─────────────────────────────────────────────────

    def _metadata_url(self, rt: _ServerRuntime) -> str:
        # RFC 8414 metadata lives at the origin, not under the MCP path
        # (e.g. https://agent.robinhood.com/.well-known/oauth-authorization-server).
        from urllib.parse import urlparse

        parsed = urlparse(rt.config.url or "")
        origin = f"{parsed.scheme}://{parsed.netloc}" if parsed.netloc else (rt.config.url or "").rstrip("/")
        return f"{origin}/.well-known/oauth-authorization-server"

    async def _fetch_oauth_metadata(self, rt: _ServerRuntime) -> dict[str, Any]:
        import httpx as _httpx

        url = self._metadata_url(rt)
        async with _httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            metadata = resp.json()
        if not isinstance(metadata, dict):
            raise OAuthError("OAuth metadata was not an object", code="mcp_oauth_metadata_invalid")
        for key in (
            "authorization_endpoint",
            "token_endpoint",
            "registration_endpoint",
            "device_authorization_endpoint",
        ):
            value = metadata.get(key)
            if value:
                from .oauth_authorization_code import require_safe_endpoint

                require_safe_endpoint(str(value), key.replace("_", " "))
        return metadata

    async def _discover_oauth_endpoints(self, rt: _ServerRuntime) -> dict[str, str]:
        metadata = await self._fetch_oauth_metadata(rt)
        if not metadata.get("device_authorization_endpoint"):
            raise OAuthError(
                "the authorization server does not advertise device authorization",
                code="mcp_oauth_device_unsupported",
            )
        return {
            "metadata": self._metadata_url(rt),
            "device": str(metadata["device_authorization_endpoint"]),
            "token": str(metadata["token_endpoint"]),
        }

    async def _oauth_http_post(self, url: str, body: dict[str, Any]) -> dict[str, Any]:
        """POST a form-encoded OAuth body; return JSON (error bodies included)."""
        import httpx as _httpx

        async with _httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(url, data=body)
            try:
                return resp.json()
            except Exception:  # noqa: BLE001
                return {"error": f"oauth_http_{resp.status_code}"}

    async def _oauth_http_post_json(self, url: str, body: dict[str, Any]) -> dict[str, Any]:
        """POST a JSON body (dynamic client registration); error bodies included."""
        import httpx as _httpx

        async with _httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(url, json=body)
            try:
                payload = resp.json()
            except Exception:  # noqa: BLE001
                return {"error": f"oauth_http_{resp.status_code}"}
        if not isinstance(payload, dict):
            return {"error": f"oauth_http_{resp.status_code}"}
        if resp.status_code >= 400 and not payload.get("error"):
            payload = {**payload, "error": f"oauth_http_{resp.status_code}"}
        return payload

    @staticmethod
    async def _open_browser(url: str) -> bool:
        """Open the system browser without blocking the event loop."""
        try:
            return await asyncio.to_thread(webbrowser.open, url)
        except Exception:  # noqa: BLE001 - a headless host still gets the URL back
            return False

    async def oauth_logout(self, server_id: str) -> dict[str, Any]:
        """Clear a server's stored credentials and disconnect it.

        The server stays configured; only its token is removed, so it is
        disconnected until a new login.
        """
        rt = self._runtimes.get(server_id)
        if rt is None:
            return {"success": False, "reason": "server not found"}
        removed = False
        if self._bridge_fetch is not None:
            try:
                payload = await self._bridge_fetch("mcp_oauth_token_clear", {"serverId": server_id})
                removed = bool((payload or {}).get("removed"))
            except Exception:  # noqa: BLE001
                removed = False
        await self._close_runtime(rt)
        if rt.config.enabled:
            rt.state = "pending"
            rt.diagnostic = rt.redact("credentials cleared; log in again to reconnect")
        return {"success": True, "serverId": server_id, "removed": removed}


__all__ = ["OAuthFlowMixin", "DEFAULT_REDIRECT_URI"]
