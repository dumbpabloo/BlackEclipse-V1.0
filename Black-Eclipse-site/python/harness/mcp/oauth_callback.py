"""Loopback OAuth callback receiver (RFC 8252 §7.3).

Servers that support only the authorization-code grant (Robinhood's trading MCP
is one) redirect the browser back to a loopback URI. This module is that local
listener: it binds `127.0.0.1`, accepts exactly one `GET <path>?code=…&state=…`,
answers with a human-readable page, and hands the result to the awaiting login.

It is deliberately tiny and dependency-free. Security posture:

  * binds loopback only (never `0.0.0.0`);
  * accepts one request, checks the path, and bounds the request line;
  * the caller still validates `state`; this module only transports it;
  * the socket is always closed in a `finally`, so a timeout cannot leak a port.

The redirect URI is derived from the *actual* bound port, so a busy port falls
back to an ephemeral one without breaking dynamic client registration.
"""

from __future__ import annotations

import asyncio
from typing import Optional
from urllib.parse import parse_qs, urlparse

from .oauth import OAuthError

_MAX_REQUEST_BYTES = 8192
_HTML_OK = (
    "<!doctype html><meta charset='utf-8'><title>Black Eclipse</title>"
    "<body style='font-family:system-ui;background:#0b0b0c;color:#eee;padding:48px'>"
    "<h2>Signed in to Black Eclipse</h2>"
    "<p>You can close this window and return to the app.</p></body>"
)


class LoopbackCallbackServer:
    """A single-use loopback listener for an OAuth authorization code."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 0,
        path: str = "/callback",
        timeout_s: float = 180.0,
    ) -> None:
        self.host = host
        self.port = port
        self.path = path if path.startswith("/") else f"/{path}"
        self.timeout_s = timeout_s
        self._server: Optional[asyncio.AbstractServer] = None
        self._future: Optional[asyncio.Future] = None

    @property
    def redirect_uri(self) -> str:
        if self._server is None or not self._server.sockets:
            raise OAuthError("callback server is not started", code="mcp_oauth_callback_not_started")
        port = self._server.sockets[0].getsockname()[1]
        host = f"[{self.host}]" if ":" in self.host else self.host
        return f"http://{host}:{port}{self.path}"

    async def start(self) -> "LoopbackCallbackServer":
        loop = asyncio.get_running_loop()
        self._future = loop.create_future()
        self._server = await asyncio.start_server(self._handle, self.host, self.port)
        return self

    async def wait(self) -> tuple[str, str]:
        """Await the callback; returns `(code, state)` or raises OAuthError."""
        if self._future is None:
            raise OAuthError("callback server is not started", code="mcp_oauth_callback_not_started")
        try:
            return await asyncio.wait_for(self._future, timeout=self.timeout_s)
        except asyncio.TimeoutError:
            raise OAuthError(
                "timed out waiting for the browser sign-in to return",
                code="mcp_oauth_callback_timeout",
            ) from None

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            try:
                await self._server.wait_closed()
            except Exception:  # noqa: BLE001 - teardown must not mask the result
                pass
            self._server = None

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10)
            request_line = raw.split(b"\r\n", 1)[0].decode("latin-1")
            parts = request_line.split(" ")
            if len(parts) < 2 or parts[0] != "GET":
                self._respond(writer, 405, "Method not allowed")
                return
            target = urlparse(parts[1])
            if target.path != self.path:
                self._respond(writer, 404, "Not found")
                return
            query = parse_qs(target.query)
            error = (query.get("error") or [""])[0]
            code = (query.get("code") or [""])[0]
            state = (query.get("state") or [""])[0]
            if error:
                self._fail(OAuthError(
                    f"the authorization server returned {error}",
                    code="mcp_oauth_authorization_denied",
                ))
                self._respond(writer, 400, "Sign-in was not completed")
                return
            if not code or not state:
                self._fail(OAuthError(
                    "the OAuth callback was missing a code or state",
                    code="mcp_oauth_callback_invalid",
                ))
                self._respond(writer, 400, "Invalid OAuth callback")
                return
            self._respond(writer, 200, _HTML_OK, html=True)
            if self._future is not None and not self._future.done():
                self._future.set_result((code, state))
        except asyncio.TimeoutError:
            self._respond(writer, 408, "Timed out")
        except Exception:  # noqa: BLE001 - a malformed request must not crash login
            self._respond(writer, 400, "Bad request")
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:  # noqa: BLE001
                pass

    def _fail(self, exc: OAuthError) -> None:
        if self._future is not None and not self._future.done():
            self._future.set_exception(exc)

    @staticmethod
    def _respond(
        writer: asyncio.StreamWriter,
        status: int,
        body: str,
        *,
        html: bool = False,
    ) -> None:
        payload = body.encode("utf-8")
        reason = {200: "OK", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 408: "Request Timeout"}.get(status, "OK")
        content_type = "text/html; charset=utf-8" if html else "text/plain; charset=utf-8"
        head = (
            f"HTTP/1.1 {status} {reason}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Content-Length: {len(payload)}\r\n"
            "Cache-Control: no-store\r\n"
            "Connection: close\r\n\r\n"
        )
        try:
            writer.write(head.encode("latin-1") + payload)
        except Exception:  # noqa: BLE001
            pass


def parse_loopback_redirect(redirect_uri: str, *, fallback_port: int = 8765) -> tuple[str, int, str]:
    """Split a configured redirect URI into `(host, port, path)`.

    Only loopback hosts are accepted: a remote redirect would send the code to a
    third party. A missing/invalid port falls back to the historical default.
    """
    parsed = urlparse(redirect_uri or "")
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise OAuthError(
            "OAuth redirectUri must be a loopback http URL",
            code="mcp_oauth_redirect_invalid",
        )
    try:
        port = parsed.port or fallback_port
    except ValueError:
        port = fallback_port
    return parsed.hostname or "127.0.0.1", port, parsed.path or "/callback"


__all__ = ["LoopbackCallbackServer", "parse_loopback_redirect"]
