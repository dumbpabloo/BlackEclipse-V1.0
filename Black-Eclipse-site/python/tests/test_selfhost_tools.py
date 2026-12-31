"""Unit tests for Phase 2/3 selfhost handoff, Phase 4 system health/repair, and install detection."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

from harness.code import promotion, selfhost, selfhost_tools
from harness.host import self_update_tools
from harness.tools import ToolRegistry


def test_register_selfhost_and_system_tools_idempotent():
    registry = ToolRegistry()
    selfhost_tools.register_selfhost_tools(registry)
    selfhost_tools.register_selfhost_tools(registry)
    self_update_tools.register_system_tools(registry)
    self_update_tools.register_system_tools(registry)
    for name in (*selfhost_tools.SELFHOST_TOOL_NAMES, *self_update_tools.SYSTEM_TOOL_NAMES):
        assert registry.get(name) is not None


def test_prepare_code_fix_authority_only_exports_when_requested(monkeypatch, tmp_path):
    fake_preview = {
        "previewDigest": "abc123def456",
        "checkoutRoot": str(tmp_path),
        "filesChanged": 1,
        "files": [{"path": "python/harness/security/floor.py", "op": "modify"}],
    }
    import harness.deps as deps

    monkeypatch.setattr(deps, "service", SimpleNamespace(code_store=object()))
    monkeypatch.setattr(promotion, "build_preview", lambda task_id, code_store: fake_preview)

    # Default: refuses without writing to disk
    res_no_export = json.loads(asyncio.run(selfhost_tools._prepare_fix_handler({"task_id": "t_auth"}, None)))
    assert res_no_export["ok"] is False
    assert res_no_export["tier"] == 3
    assert res_no_export["code"] == "SELFHOST_AUTHORITY_REFUSED"
    assert "maintenancePreviewPath" not in res_no_export
    assert not (tmp_path / ".black-eclipse" / "maintenance").exists()

    # Explicit export_maintenance=True: writes bundle and returns CLI command
    res_export = json.loads(
        asyncio.run(
            selfhost_tools._prepare_fix_handler(
                {"task_id": "t_auth", "export_maintenance": True}, None,
            )
        )
    )
    assert res_export["ok"] is False
    assert res_export["tier"] == 3
    assert "npm run self:maintenance -- execute --preview" in res_export["command"]
    assert (tmp_path / res_export["maintenancePreviewPath"]).is_file()

    # A preview with no digest fails honestly instead of raising.
    fake_preview.pop("previewDigest")
    res_bad = json.loads(
        asyncio.run(
            selfhost_tools._prepare_fix_handler(
                {"task_id": "t_auth", "export_maintenance": True}, None,
            )
        )
    )
    assert res_bad["ok"] is False
    assert res_bad["code"] == "MISSING_DIGEST"


def test_prepare_code_fix_tier2_ok(monkeypatch, tmp_path):
    fake_preview = {
        "previewDigest": "tier2digest",
        "checkoutRoot": str(tmp_path),
        "filesChanged": 1,
        "files": [{"path": "python/harness/evolution/tools.py", "op": "modify"}],
    }
    import harness.deps as deps

    monkeypatch.setattr(deps, "service", SimpleNamespace(code_store=object()))
    monkeypatch.setattr(promotion, "build_preview", lambda task_id, code_store: fake_preview)
    monkeypatch.setattr(selfhost, "preflight_python_syntax", lambda p: [])
    monkeypatch.setattr(selfhost, "preflight_python_boot", lambda p: {"ok": True, "checked": []})

    res = json.loads(asyncio.run(selfhost_tools._prepare_fix_handler({"task_id": "t_ok"}, None)))
    assert res["ok"] is True
    assert res["tier"] == 2
    assert res["requiresOperatorApproval"] is True
    assert res["landingPlan"]["restartRequired"] is True


def test_packaged_rust_install_wins_over_ancestor_git(tmp_path):
    # Simulate a packaged Rust be-server install nested inside an unrelated git repo
    (tmp_path / ".git").mkdir()
    app = tmp_path / "install" / "app"
    (app / "dist-spa").mkdir(parents=True)
    (app / "dist-spa" / "index.html").write_text("<html></html>", encoding="utf-8")
    (app / "be-server.exe").write_text("", encoding="utf-8")
    nested = app / "python" / "harness" / "host"
    nested.mkdir(parents=True)

    shape, root = self_update_tools._detect_install_shape(nested / "self_update_tools.py")
    assert shape == "packaged"
    assert root == str(app)


def test_system_health_and_request_repair(monkeypatch):
    health = json.loads(asyncio.run(self_update_tools._health_handler({}, None)))
    assert health["ok"] is True
    assert health["installShape"] in ("source_checkout", "packaged", "unknown")

    captured = {}

    class FakeApprovals:
        def request_kind(self, **kwargs):
            captured.update(kwargs)
            return {"id": "apr_sys", **kwargs}

    import harness.deps as deps

    monkeypatch.setattr(deps, "service", SimpleNamespace(approvals=FakeApprovals()))
    req = json.loads(
        asyncio.run(
            self_update_tools._request_repair_handler(
                {"action": "stage_update", "reason": "v0.4.42 available"},
                SimpleNamespace(run_id="run_sys"),
            )
        )
    )
    assert req["ok"] is True
    assert req["status"] == "awaiting_operator_approval"
    assert captured["kind"] == self_update_tools.APPROVAL_KIND
    assert captured["risk"] == "high"

    bad = json.loads(asyncio.run(self_update_tools._request_repair_handler({"action": "rm_rf"}, None)))
    assert bad["ok"] is False
    assert bad["code"] == "INVALID_REPAIR_ACTION"
