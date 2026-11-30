"""W17: zipped and git bundle import (upload route + validation)."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-bundle-import-"), "agent-memory.db"),
)
os.environ.setdefault(
    "BLACK_ECLIPSE_SKILLS_DIR",
    os.path.join(tempfile.mkdtemp(prefix="be-bundle-import-skills-"), "skills"),
)

import pytest  # noqa: E402

import harness.routers.plugins as plugins_route  # noqa: E402
from harness.plugins.bundle import (  # noqa: E402
    BundleError,
    read_bundle_git,
    read_bundle_source,
    read_bundle_zip,
)

MANIFEST = {
    "id": "zipped-review",
    "name": "Zipped review",
    "version": "1.0.0",
    "runtime": {"type": "declarative"},
    "permissions": ["skills.contribute"],
}


def _zip(files: dict[str, str], *, prefix: str = "bundle/") -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, text in files.items():
            archive.writestr(f"{prefix}{name}", text)
    return buffer.getvalue()


def _bundle_files() -> dict[str, str]:
    return {
        "plugin.json": json.dumps(MANIFEST),
        "README.md": "# Review\n",
        "skills/review/SKILL.md": "# Review\n",
        "mcp.json": json.dumps({"servers": {"review-tools": {"command": "npx"}}}),
    }


def test_a_github_style_zip_reads_the_nested_bundle():
    bundle = read_bundle_zip(_zip(_bundle_files()))
    assert bundle.manifest.id == "zipped-review"
    assert bundle.skills == ["review"]
    assert [server.id for server in bundle.mcp_servers] == ["review-tools"]
    assert bundle.files["README.md"] == "# Review\n"


def test_zip_slip_members_are_refused():
    data = _zip({"../evil.md": "no", "plugin.json": json.dumps(MANIFEST)})
    with pytest.raises(BundleError) as caught:
        read_bundle_zip(data)
    assert caught.value.code == "PLUGIN_BUNDLE_PATH_UNSAFE"


def test_symlink_members_are_refused():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("plugin.json", json.dumps(MANIFEST))
        info = zipfile.ZipInfo("link.md")
        info.external_attr = (0o120777 << 16)
        archive.writestr(info, "/etc/passwd")
    with pytest.raises(BundleError) as caught:
        read_bundle_zip(buffer.getvalue())
    assert caught.value.code == "PLUGIN_BUNDLE_PATH_UNSAFE"


def test_invalid_zip_and_base64_are_named():
    with pytest.raises(BundleError) as caught:
        read_bundle_zip(b"not a zip")
    assert caught.value.code == "PLUGIN_BUNDLE_ZIP_INVALID"
    with pytest.raises(BundleError) as caught:
        read_bundle_source(zip_base64="!!!not base64!!!")
    assert caught.value.code == "PLUGIN_BUNDLE_ZIP_INVALID"
    with pytest.raises(BundleError) as caught:
        read_bundle_source()
    assert caught.value.code == "PLUGIN_BUNDLE_SOURCE_REQUIRED"


def test_a_zip_cannot_bypass_the_manifest_rules():
    files = _bundle_files()
    files["plugin.json"] = json.dumps({**MANIFEST, "permissions": ["root.everything"]})
    with pytest.raises(BundleError) as caught:
        read_bundle_zip(_zip(files))
    assert caught.value.code == "PLUGIN_BUNDLE_INVALID"
    assert "unknown permission" in caught.value.message


def test_git_accepts_only_public_https_and_a_shallow_clone(monkeypatch, tmp_path):
    with pytest.raises(BundleError) as caught:
        read_bundle_git("http://example.com/repo.git")
    assert caught.value.code == "PLUGIN_BUNDLE_GIT_INVALID"
    with pytest.raises(BundleError) as caught:
        read_bundle_git("https://user:pass@example.com/repo.git")
    assert caught.value.code == "PLUGIN_BUNDLE_GIT_INVALID"

    monkeypatch.setattr("shutil.which", lambda name: "C:/git/git.exe" if name == "git" else None)
    calls: list[list[str]] = []

    def fake_run(argv, **kwargs):
        calls.append(argv)
        target = Path(argv[-1])
        target.mkdir(parents=True, exist_ok=True)
        (target / "plugin.json").write_text(json.dumps(MANIFEST), encoding="utf-8")
        return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

    monkeypatch.setattr("subprocess.run", fake_run)
    bundle = read_bundle_git("https://github.com/example/review-plugin")
    assert bundle.manifest.id == "zipped-review"
    assert calls and "--depth" in calls[0] and "1" in calls[0]


def test_git_failure_is_named(monkeypatch):
    monkeypatch.setattr("shutil.which", lambda name: "git")
    monkeypatch.setattr(
        "subprocess.run",
        lambda argv, **kwargs: subprocess.CompletedProcess(argv, 128, stdout="", stderr="repository not found"),
    )
    with pytest.raises(BundleError) as caught:
        read_bundle_git("https://github.com/example/missing")
    assert caught.value.code == "PLUGIN_BUNDLE_GIT_FAILED"
    assert "repository not found" in caught.value.message


def test_the_operator_route_installs_a_zipped_bundle(monkeypatch):
    installed: dict = {}

    class _Manager:
        async def install_package(self, manifest, files, **kwargs):
            installed.update({"manifest": manifest, "files": files, "kwargs": kwargs})
            return {"ok": True, "plugin": {"id": manifest["id"]}}

    monkeypatch.setattr(plugins_route.service, "plugins", _Manager(), raising=False)
    zip_base64 = base64.b64encode(_zip(_bundle_files())).decode()
    result = asyncio.run(plugins_route.import_plugin_bundle(
        plugins_route.BundleImportBody(zipBase64=zip_base64), True,
    ))
    assert result["success"] is True
    assert result["installed"] == "zipped-review"
    assert result["skillsFound"] == ["review"]
    assert result["skillsInstalled"][0]["status"] == "draft"
    assert installed["kwargs"]["enable"] is False
    assert "plugin.json" not in installed["files"]


def test_the_operator_route_reports_a_bad_bundle(monkeypatch):
    class _Manager:
        async def install_package(self, manifest, files, **kwargs):  # pragma: no cover
            return {}

    monkeypatch.setattr(plugins_route.service, "plugins", _Manager(), raising=False)
    zip_base64 = base64.b64encode(_zip({"plugin.json": "{not json"})).decode()
    with pytest.raises(Exception) as caught:
        asyncio.run(plugins_route.import_plugin_bundle(
            plugins_route.BundleImportBody(zipBase64=zip_base64), True,
        ))
    assert getattr(caught.value, "status_code", None) == 422
