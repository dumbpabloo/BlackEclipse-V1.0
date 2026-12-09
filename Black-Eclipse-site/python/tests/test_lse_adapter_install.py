"""A drafted broker/API adapter can actually be installed — not just written.

The gap this covers: `capability_adapter` wrote a DISABLED draft under
`.black-eclipse/adapters/<id>/`, and there was no in-app path from that folder to
a live plugin. The plugin surface's `install` accepts a directory, so this test
drives the real manager end to end: draft -> install (disabled) -> plugin_list
-> capability_status.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.capabilities.adapter import author_adapter
from harness.capabilities.tools import capability_status

from plugins_helpers import env  # noqa: F401 - pytest fixture


def test_adapter_draft_installs_disabled_and_is_visible(tmp_path, env):  # noqa: ANN001
    draft = author_adapter(
        "London Strategic Edge preview candles and catalogue lookups",
        base_url="https://download.londonstrategicedge.com",
        tools=[
            {"name": "lse_usage", "method": "GET", "path": "/v3/usage"},
            {"name": "lse_pairs", "method": "GET", "path": "/v3/pairs"},
            {"name": "lse_preview", "method": "GET", "path": "/v3/preview"},
        ],
        root=tmp_path,
        adapter_id="lse-data",
        credential_names=["LSE_API_KEY"],
    )
    assert draft.to_dict()["installed"] is False

    result = asyncio.run(env.manager.install(draft.directory, enable=False, operator=True))
    assert result["plugin"]["pluginId"] == "lse-data"
    assert result["plugin"]["enabled"] is False

    listed = env.manager.list()
    ids = {item.get("pluginId") for item in listed}
    assert "lse-data" in ids

    ctx = env.ctx()
    ctx.plugin_manager = env.manager
    ctx.workspace = SimpleNamespace(root=tmp_path, id="ws_adapter")
    text, data = asyncio.run(capability_status({"capabilityId": "lse-data"}, ctx))
    assert data["status"] == "ok"
    assert data["kind"] == "adapter_draft"
    assert data["state"] == "installed"
    assert data["enabled"] is False
    assert "installed adapter plugin" in text


def test_second_install_replaces_rather_than_no_ops(tmp_path, env):  # noqa: ANN001
    draft = author_adapter(
        "London Strategic Edge preview candles",
        base_url="https://download.londonstrategicedge.com",
        tools=[{"name": "lse_preview", "method": "GET", "path": "/v3/preview"}],
        root=tmp_path,
        adapter_id="lse-data",
        credential_names=["LSE_API_KEY"],
    )
    first = asyncio.run(env.manager.install(draft.directory, enable=False, operator=True, replace=True))
    second = asyncio.run(env.manager.install(draft.directory, enable=False, operator=True, replace=True))
    assert first["plugin"]["pluginId"] == second["plugin"]["pluginId"] == "lse-data"
    assert second["plugin"]["enabled"] is False
    assert second.get("alreadyInstalled") is not True
