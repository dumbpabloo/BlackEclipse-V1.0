"""W17: Agent Plugins 1.0 bundle import/validate/export."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from harness.plugins.bundle import (
    BundleError,
    PluginBundle,
    bundle_summary,
    export_bundle,
    read_bundle,
    write_bundle,
)
from harness.plugins.manifest import PluginManifest

MANIFEST = {
    "id": "third-party-review",
    "name": "Third-party review",
    "version": "1.2.0",
    "runtime": {"type": "declarative"},
    "permissions": ["skills.contribute"],
    "description": "A sample Agent Plugins 1.0 bundle",
}


def _write_bundle(root: Path, *, manifest: dict | None = None, mcp: dict | None = None,
                  permissions: list[str] | None = None) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    payload = dict(manifest or MANIFEST)
    if permissions is not None:
        payload["permissions"] = permissions
    (root / "plugin.json").write_text(json.dumps(payload), encoding="utf-8")
    (root / "README.md").write_text("# Review plugin\n", encoding="utf-8")
    (root / "skills" / "review").mkdir(parents=True)
    (root / "skills" / "review" / "SKILL.md").write_text("# Review\n", encoding="utf-8")
    if mcp is not None:
        (root / "mcp.json").write_text(json.dumps(mcp), encoding="utf-8")
    return root


def _mcp() -> dict:
    return {
        "servers": {
            "review-tools": {"command": "npx", "args": ["-y", "@review/mcp"], "env": {"MODE": "read"}},
            "review-http": {"url": "https://mcp.example.com/mcp"},
        }
    }


def test_a_bundle_reads_its_manifest_mcp_servers_and_skills(tmp_path):
    bundle = read_bundle(_write_bundle(tmp_path / "bundle", mcp=_mcp()))
    assert bundle.manifest.id == "third-party-review"
    # Servers are ordered by id so a round-trip is deterministic.
    assert [server.id for server in bundle.mcp_servers] == ["review-http", "review-tools"]
    assert bundle.mcp_servers[1].args == ["-y", "@review/mcp"]
    assert bundle.mcp_servers[0].url == "https://mcp.example.com/mcp"
    assert bundle.skills == ["review"]
    summary = bundle_summary(bundle)
    assert summary["fileCount"] >= 2
    assert summary["mcpServers"] == ["review-http", "review-tools"]
    package = bundle.to_package()
    assert "plugin.json" not in package["files"]
    assert package["manifest"]["id"] == "third-party-review"


def test_a_bundle_round_trips_through_write_and_read(tmp_path):
    first = read_bundle(_write_bundle(tmp_path / "one", mcp=_mcp()))
    destination = write_bundle(first, tmp_path / "two")
    second = read_bundle(destination)
    assert second.manifest.model_dump() == first.manifest.model_dump()
    assert second.files == first.files
    assert [server.to_dict() for server in second.mcp_servers] == [
        server.to_dict() for server in first.mcp_servers
    ]
    assert second.skills == first.skills


def test_an_unknown_permission_is_refused_not_ignored(tmp_path):
    root = _write_bundle(tmp_path / "bad", permissions=["root.everything"])
    with pytest.raises(BundleError) as caught:
        read_bundle(root)
    assert caught.value.code == "PLUGIN_BUNDLE_INVALID"
    assert "unknown permission" in caught.value.message


def test_an_unknown_manifest_key_is_refused(tmp_path):
    manifest = dict(MANIFEST, surprise="yes")
    root = _write_bundle(tmp_path / "bad-key", manifest=manifest)
    with pytest.raises(BundleError) as caught:
        read_bundle(root)
    assert caught.value.code == "PLUGIN_BUNDLE_INVALID"


def test_a_bundle_without_a_manifest_is_refused(tmp_path):
    root = tmp_path / "empty"
    root.mkdir()
    with pytest.raises(BundleError) as caught:
        read_bundle(root)
    assert caught.value.code == "PLUGIN_BUNDLE_MANIFEST_MISSING"


def test_mcp_servers_are_validated_and_inert_on_import(tmp_path):
    for bad in (
        {"servers": {"Bad ID": {"command": "npx"}}},
        {"servers": {"ok": {}}},
        {"servers": {"ok": {"url": "http://example.com/mcp"}}},
        {"servers": {"ok": {"command": "npx", "args": "not-a-list"}}},
        {"servers": {"ok": {"command": "npx", "env": {"A": 1}}}},
    ):
        root = _write_bundle(tmp_path / f"bad-{abs(hash(json.dumps(bad, sort_keys=True)))}", mcp=bad)
        with pytest.raises(BundleError) as caught:
            read_bundle(root)
        assert caught.value.code == "PLUGIN_BUNDLE_MCP_INVALID", bad

    bundle = read_bundle(_write_bundle(tmp_path / "good", mcp=_mcp()))
    for server in bundle.mcp_servers:
        payload = server.to_dict()
        assert payload["enabled"] is False
        assert payload["selectedTools"] == []


def test_a_binary_file_is_refused(tmp_path):
    root = _write_bundle(tmp_path / "binary")
    (root / "image.png").write_bytes(b"\x89PNG\x00\x00binary")
    with pytest.raises(BundleError) as caught:
        read_bundle(root)
    assert caught.value.code == "PLUGIN_BUNDLE_BINARY"


def test_export_writes_a_readable_bundle(tmp_path):
    manifest = PluginManifest.model_validate(MANIFEST)
    destination = export_bundle(
        manifest,
        {"README.md": "# Exported\n", "skills/review/SKILL.md": "# Review\n"},
        destination=tmp_path / "exported",
    )
    again = read_bundle(destination)
    assert again.manifest.id == "third-party-review"
    assert again.files["README.md"] == "# Exported\n"
    assert again.skills == ["review"]


def test_bundle_tools_are_registered():
    from harness.plugins.tools import register_plugin_tools
    from harness.tools import ToolRegistry

    registry = ToolRegistry()
    register_plugin_tools(registry)
    assert registry.get("plugin_bundle_import") is not None
    assert registry.get("plugin_bundle_export") is not None
