"""Unit tests for harness.mcp.app_snapshot."""

from __future__ import annotations

from pathlib import Path

import pytest

from harness.artifacts.storage import LocalArtifactStorage
from harness.mcp.app_snapshot import (
    MAX_MCP_APP_BYTES,
    McpAppSnapshotError,
    extract_ui_resource_uri,
    snapshot_mcp_app,
    validate_csp_domains,
    validate_permissions,
)
from harness.visuals.store import VisualArtifactStore


def test_extract_ui_resource_uri() -> None:
    assert extract_ui_resource_uri({"ui": {"resourceUri": "ui://demo/widget"}}) == "ui://demo/widget"
    assert extract_ui_resource_uri({"ui/resourceUri": "ui://legacy/card"}) == "ui://legacy/card"
    assert extract_ui_resource_uri({"ui": {"resourceUri": "https://evil.com"}}) is None
    assert extract_ui_resource_uri(None) is None


def test_csp_and_permissions_validation() -> None:
    domains = validate_csp_domains(
        [
            "https://api.example.com",
            "wss://stream.example.com",
            "http://127.0.0.1:3100",
            "https://localhost",
            "https://10.0.0.1",
            "javascript:alert(1)",
        ]
    )
    assert domains == ("https://api.example.com", "wss://stream.example.com")
    assert validate_permissions(["camera", "invalid", "clipboardWrite"]) == ("camera", "clipboardWrite")


def test_snapshot_enforces_5mib_cap_and_external_provenance(tmp_path: Path) -> None:
    store = VisualArtifactStore(storage=LocalArtifactStorage(root=tmp_path))
    ref = snapshot_mcp_app(
        html="<html><head></head><body><div>hi</div></body></html>",
        server_id="srv_1",
        tool_name="chart_widget",
        resource_uri="ui://srv_1/chart",
        csp_domains=["https://cdn.example.com"],
        permissions=["clipboardWrite"],
        store=store,
    )
    assert ref.provenance == "mcp_external"
    saved_html = store.read_html(ref.attachment_id) or ""
    assert "Content-Security-Policy" in saved_html
    assert "https://cdn.example.com" in saved_html

    with pytest.raises(McpAppSnapshotError, match="5 MiB"):
        snapshot_mcp_app(
            html="x" * (MAX_MCP_APP_BYTES + 1),
            server_id="srv_1",
            tool_name="huge",
            resource_uri="ui://srv_1/huge",
            store=store,
        )
