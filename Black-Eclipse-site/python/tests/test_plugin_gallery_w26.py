"""W26: bundled gallery + preview-before-install."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from types import SimpleNamespace

from harness.plugins.manager import PluginManager
from harness.plugins.registry_client import bundled_index, load_index

MANIFEST = {
    "id": "gallery-review",
    "name": "Gallery review",
    "version": "1.2.0",
    "description": "A preview fixture",
    "runtime": {"type": "declarative"},
    "permissions": ["skills.contribute"],
}


def _zip_bytes() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("plugin.json", json.dumps(MANIFEST))
        archive.writestr("README.md", "# Gallery\n")
        archive.writestr("skills/review/SKILL.md", "# Review\n")
    return buffer.getvalue()


def _manager(index: dict) -> PluginManager:
    manager = object.__new__(PluginManager)
    manager.registry_index = lambda source=None: index  # type: ignore[method-assign]
    manager.store = SimpleNamespace(get_plugin=lambda plugin_id: None)
    manager._oauth_transport = None
    return manager


def test_without_a_configured_registry_the_bundled_gallery_is_served(monkeypatch):
    monkeypatch.delenv("HARNESS_PLUGIN_REGISTRY_URL", raising=False)
    index = load_index(None)
    assert index["bundled"] is True
    assert index["name"] == "Eclipse bundled gallery"
    ids = {entry["id"] for entry in index["plugins"]}
    assert {"eclipse.research-pack", "eclipse.deliverables-pack"} <= ids
    assert bundled_index()["plugins"][0]["description"]


def test_bundled_entries_are_listed_but_not_installable():
    index = load_index(None)
    manager = _manager(index)
    preview = manager.registry_preview("eclipse.research-pack")
    assert preview["installable"] is False
    assert preview["downloadUrl"] is None
    assert preview["bundled"] is True
    assert preview["permissions"] == ["read"]
    assert preview["installedVersion"] is None


def test_preview_reads_the_manifest_without_installing(tmp_path):
    payload = _zip_bytes()
    archive = tmp_path / "gallery-review.zip"
    archive.write_bytes(payload)
    index = {
        "name": "Test gallery",
        "plugins": [
            {
                **MANIFEST,
                "publisher": "Eclipse",
                "category": "research",
                "tags": ["fixture"],
                "permissions": ["skills.contribute"],
                "checksum": hashlib.sha256(payload).hexdigest(),
                "downloadUrl": str(archive),
                "verification": "checksum",
            },
        ],
    }
    manager = _manager(index)
    preview = manager.registry_preview("gallery-review")
    assert preview["installable"] is True
    assert preview["name"] == "Gallery review"
    assert preview["files"] == 3
    assert preview["permissions"] == ["skills.contribute"]
    assert preview["checksum"] == hashlib.sha256(payload).hexdigest()
    assert preview["installedVersion"] is None
    assert preview["upToDate"] is False
    # The temp extraction is removed; nothing was "installed" (the stub store
    # would have been asked again if install had run).
    assert not any(tmp_path.glob("be-registry-*"))


def test_a_checksum_mismatch_refuses_before_any_install(tmp_path):
    archive = tmp_path / "bad.zip"
    archive.write_bytes(_zip_bytes())
    index = {
        "name": "Test gallery",
        "plugins": [{
            **MANIFEST,
            "checksum": "0" * 64,
            "downloadUrl": str(archive),
        }],
    }
    manager = _manager(index)
    try:
        manager.registry_preview("gallery-review")
    except Exception as exc:  # noqa: BLE001
        assert getattr(exc, "code", "") == "PLUGIN_CHECKSUM_MISMATCH"
    else:  # pragma: no cover - the refusal is the point
        raise AssertionError("a checksum mismatch must refuse the preview")
