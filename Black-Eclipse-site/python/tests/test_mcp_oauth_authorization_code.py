"""Authorization-code + PKCE login (servers without a device grant).

Offline: the local OAuth fixture advertises authorization-code, dynamic client
registration and token endpoints. The "browser" is a fake that calls the
fixture's authorize endpoint and then the loopback callback, so the whole path
(PKCE, DCR, callback, exchange, vault write) is exercised with no network.
"""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time

import pytest

from harness.mcp.config import MCPServerConfig
from harness.mcp.oauth import OAuthError
from harness.mcp.oauth_authorization_code import build_authorization_url, pkce_pair
from harness.mcp.oauth_callback import LoopbackCallbackServer
from harness.mcp.presets import (
    classify_tool_effect_hint,
    integration,
    integration_to_config,
)

TOKEN = "ac-fixture-token"


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture()
def oauth_server():
    fixture = os.path.join(os.path.dirname(__file__), "mcp_fixtures", "oauth_fixture.py")
    port = _free_port()
    proc = subprocess.Popen(
        [sys.executable, fixture, str(port)],
        env={
            **os.environ,
            "OAUTH_FIXTURE_TOKEN": TOKEN,
            # Robinhood-style: authorization-code only, no device grant.
            "OAUTH_FIXTURE_NO_DEVICE": "1",
        },
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(150):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            pytest.fail("oauth fixture did not start")
        yield port
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:  # noqa: BLE001
            proc.kill()


def _bridge():
    state: dict = {}

    async def fetch(capability, params):
        server_id = params.get("serverId")
        if capability == "mcp_oauth_token_set":
            state[server_id] = dict(params)
            return {"status": "OK"}
        if capability == "mcp_oauth_token_get":
            return {"status": "OK", "token": state.get(server_id)}
        if capability == "mcp_oauth_token_clear":
            removed = state.pop(server_id, None) is not None
            return {"status": "OK", "removed": removed}
        return {"status": "OK"}

    return state, fetch


# ── pure pieces ─────────────────────────────────────────────────────────────


def test_pkce_pair_is_within_rfc_bounds():
    verifier, challenge = pkce_pair()
    assert 43 <= len(verifier) <= 128
    assert "=" not in challenge and "+" not in challenge and "/" not in challenge


def test_authorization_url_carries_pkce_scope_and_resource():
    url = build_authorization_url(
        "https://robinhood.com/oauth",
        client_id="client-1",
        redirect_uri="http://127.0.0.1:8765/callback",
        state="st",
        code_challenge="ch",
        scope="internal",
        resource="https://agent.robinhood.com/mcp/trading",
    )
    assert url.startswith("https://robinhood.com/oauth?")
    assert "code_challenge_method=S256" in url
    assert "scope=internal" in url
    assert "resource=https%3A%2F%2Fagent.robinhood.com%2Fmcp%2Ftrading" in url


@pytest.mark.asyncio
async def test_loopback_callback_accepts_one_code_and_closes():
    import httpx

    server = LoopbackCallbackServer(port=0, timeout_s=5)
    await server.start()
    try:
        redirect = server.redirect_uri
        assert redirect.startswith("http://127.0.0.1:")
        async with httpx.AsyncClient() as client:
            resp = await client.get(redirect, params={"code": "abc", "state": "xyz"})
        assert resp.status_code == 200
        assert await server.wait() == ("abc", "xyz")
    finally:
        await server.close()


@pytest.mark.asyncio
async def test_loopback_callback_reports_denial():
    import httpx

    server = LoopbackCallbackServer(port=0, timeout_s=5)
    await server.start()
    try:
        async with httpx.AsyncClient() as client:
            await client.get(server.redirect_uri, params={"error": "access_denied"})
        with pytest.raises(OAuthError) as exc:
            await server.wait()
        assert exc.value.code == "mcp_oauth_authorization_denied"
    finally:
        await server.close()


# ── end to end ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_authorization_code_login_end_to_end(oauth_server):
    from harness.mcp.manager import MCPManager

    base = f"http://127.0.0.1:{oauth_server}"
    config = MCPServerConfig(
        id="rh",
        transport="http",
        url=f"{base}/mcp",
        auth={"kind": "oauth", "scope": "read"},
        enabled=True,
        selected_tools=["echo"],
        tool_effects={"echo": "read"},
    )
    mgr = MCPManager([config])
    state, fetch = _bridge()
    mgr.set_bridge_fetch(fetch)

    seen: dict = {}

    async def fake_browser(url: str) -> bool:
        import httpx

        seen["url"] = url
        async with httpx.AsyncClient() as client:
            approved = (await client.get(url)).json()
            await client.get(approved["redirect_uri"], params={
                "code": approved["code"], "state": approved["state"],
            })
        return True

    result = await mgr.oauth_login("rh", open_browser=fake_browser, timeout_s=10)
    assert result["success"] is True, result
    assert result["mode"] == "authorization_code"
    assert "code_challenge_method=S256" in seen["url"]
    assert "scope=read" in seen["url"]
    assert "resource=" in seen["url"]

    stored = state["rh"]
    assert stored["accessToken"] == TOKEN
    assert stored["clientId"] == "fixture-client-id"
    assert stored["refreshToken"] == "refresh-1"
    assert isinstance(stored["expiresAt"], int)
    # The token never appears in a public config view.
    assert TOKEN not in repr(mgr.public_configs())


@pytest.mark.asyncio
async def test_authorization_code_login_rejects_state_mismatch(oauth_server):
    from harness.mcp.manager import MCPManager

    base = f"http://127.0.0.1:{oauth_server}"
    config = MCPServerConfig(
        id="rh2", transport="http", url=f"{base}/mcp",
        auth={"kind": "oauth"}, enabled=True,
    )
    mgr = MCPManager([config])
    state, fetch = _bridge()
    mgr.set_bridge_fetch(fetch)

    async def bad_browser(url: str) -> bool:
        import httpx

        async with httpx.AsyncClient() as client:
            approved = (await client.get(url)).json()
            await client.get(approved["redirect_uri"], params={
                "code": approved["code"], "state": "not-the-state",
            })
        return True

    result = await mgr.oauth_login("rh2", open_browser=bad_browser, timeout_s=10)
    assert result["success"] is False
    assert result["code"] == "mcp_oauth_state_mismatch"
    assert "rh2" not in state


# ── preset / effect hints ───────────────────────────────────────────────────


def test_robinhood_preset_shape_and_scope():
    spec = integration("robinhood_trading")
    assert spec is not None
    assert spec.transport == "http" and spec.oauth is True
    assert spec.url == "https://agent.robinhood.com/mcp/trading"
    assert spec.oauth_scope == "internal"
    assert "unverified" in spec.notes.lower()

    entry = integration_to_config(spec)
    assert entry["enabled"] is False and entry["selected_tools"] == []
    assert entry["auth"] == {"kind": "oauth", "scope": "internal"}
    # Parses and passes screening as a real (disabled) config.
    MCPServerConfig(**entry)


def test_trading_verbs_are_external_action_hints():
    assert classify_tool_effect_hint("place_equity_order") == "external_action"
    assert classify_tool_effect_hint("cancel_order") == "external_action"
    assert classify_tool_effect_hint("get_orders") == "read"
    assert classify_tool_effect_hint("get_buying_power") == "read"


def _robinhood_config() -> MCPServerConfig:
    return MCPServerConfig(
        id="rh-provider",
        transport="http",
        url="https://agent.robinhood.com/mcp/trading",
        auth={"kind": "oauth", "scope": "internal"},
    )


def test_oauth_provider_carries_scope_and_refuses_implicit_browser_login():
    from harness.mcp.client import MCPConnection
    from harness.mcp.manager import MCPManager

    config = _robinhood_config()
    manager = MCPManager([config])
    runtime = manager._runtimes["rh-provider"]
    # Discovery is at the origin, not under /mcp/trading.
    assert manager._metadata_url(runtime) == (
        "https://agent.robinhood.com/.well-known/oauth-authorization-server"
    )

    async def bridge(_capability, _params):
        return {"status": "OK", "token": None}

    connection = MCPConnection(config, bridge_fetch=bridge)
    provider = connection._oauth_provider()
    assert provider is not None
    assert provider.context.client_metadata.scope == "internal"
    assert provider.context.redirect_handler is not None

    async def _call():
        with pytest.raises(OAuthError) as exc:
            await provider.context.redirect_handler("https://robinhood.com/oauth?x=1")
        assert exc.value.code == "mcp_oauth_login_required"

    import asyncio

    asyncio.run(_call())
