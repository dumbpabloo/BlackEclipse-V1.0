"""Unit and integration tests for visual_store, signing, tools, and renderer."""

from __future__ import annotations

import asyncio
import base64
import types
from pathlib import Path

import pytest

from harness.artifacts.storage import LocalArtifactStorage
from harness.tools import ToolContext, ToolRegistry
from harness.visuals import tools as visual_tools
from harness.visuals.renderer import (
    PreviewResult,
    PublishMeasureResult,
    extract_fallback_text,
    find_chrome_executable,
)
from harness.visuals.store import VisualArtifactStore


def test_visual_store_saves_html_sidecar_and_verifies_hmac(tmp_path: Path) -> None:
    storage = LocalArtifactStorage(root=tmp_path)
    store = VisualArtifactStore(storage=storage)
    rec = store.save_visual(
        html="<div><h1>Sharpe Ratio</h1><p>1.84</p></div>",
        title="Strategy Card",
        height=420,
        provenance="computed",
        thread_id="t1",
        run_id="r1",
        heights=[{"width": 728, "height": 420}],
        data_sources=["JDdS daily close"],
        text_sidecar=extract_fallback_text("<div><h1>Sharpe Ratio</h1><p>1.84</p><script>x()</script></div>"),
    )
    assert rec.has_text_sidecar is True
    assert "Sharpe Ratio" in (store.read_text_sidecar(rec.attachment_id) or "")
    assert "x()" not in (store.read_text_sidecar(rec.attachment_id) or "")
    assert "<h1>Sharpe Ratio</h1>" in (store.read_html(rec.attachment_id) or "")

    sig, exp = store.sign(rec.attachment_id, ttl_s=120)
    assert store.verify(rec.attachment_id, sig, exp) is True
    assert store.verify(rec.attachment_id, "bad", exp) is False
    assert store.verify(rec.attachment_id, sig, 1) is False

    recent = store.recent_for_thread("t1")
    assert len(recent) == 1
    assert recent[0]["attachmentId"] == rec.attachment_id

    assert store.set_viewer_theme("t1", "light") == "light"
    assert store.get_viewer_theme("t1") == "light"
    assert store.get_viewer_theme("other") == "dark"


def test_visual_store_survives_restart_with_stable_signing_key(tmp_path: Path) -> None:
    storage = LocalArtifactStorage(root=tmp_path)
    first = VisualArtifactStore(storage=storage)
    rec = first.save_visual(
        html="<p>persisted visual</p>",
        title="Persisted",
        height=300,
        thread_id="thread-a",
        run_id="run-1",
        text_sidecar="persisted visual",
    )
    sig, exp = first.sign(rec.attachment_id, ttl_s=600)

    restarted = VisualArtifactStore(storage=LocalArtifactStorage(root=tmp_path))
    loaded = restarted.get(rec.attachment_id)
    assert loaded is not None
    assert loaded.title == "Persisted"
    assert restarted.read_html(rec.attachment_id) == "<p>persisted visual</p>"
    assert restarted.read_text_sidecar(rec.attachment_id) == "persisted visual"
    # URLs signed before the restart still verify with the persisted key.
    assert restarted.verify(rec.attachment_id, sig, exp) is True
    recent = restarted.recent_for_thread("thread-a")
    assert [entry["attachmentId"] for entry in recent] == [rec.attachment_id]
    assert recent[0]["url"].startswith(f"/api/visuals/{rec.attachment_id}?sig=")
    # A persisted transcript URL can be re-signed before its short TTL expires.
    refreshed = restarted.refresh_ref(rec.attachment_id)
    assert refreshed is not None and refreshed["url"].startswith(
        f"/api/visuals/{rec.attachment_id}?sig="
    )
    assert restarted.refresh_ref("vis_missing") is None


def test_visual_tools_register_on_real_registry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from harness.tool_turn import _NATIVE_UI_TOOLS

    assert "visual_render" in _NATIVE_UI_TOOLS
    registry = ToolRegistry()
    visual_tools.register_visual_tools(registry)
    preview = registry.get("visual_preview")
    render = registry.get("visual_render")
    assert preview is not None and render is not None
    assert isinstance(preview.input_schema, dict) and preview.input_schema.get("properties")
    assert isinstance(render.input_schema, dict) and "title" in render.input_schema["properties"]
    assert preview.permission == "read" and render.permission == "read"

    store = VisualArtifactStore(storage=LocalArtifactStorage(root=tmp_path))
    monkeypatch.setattr(visual_tools, "get_visual_store", lambda: store)

    async def fake_preview(html: str, *, width: int = 728, appearance: str = "dark") -> PreviewResult:
        return PreviewResult(
            available=True,
            width=width,
            content_height=140,
            captured_height=140,
            png_base64=base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode("ascii"),
            console_messages=["[error] boom"],
            missing_images=[],
        )

    async def fake_measure(html: str, *, appearance: str = "dark") -> PublishMeasureResult:
        return PublishMeasureResult(
            available=True,
            heights=[{"width": w, "height": 140} for w in (320, 728, 1144)],
            text_sidecar="Published text",
        )

    monkeypatch.setattr(visual_tools, "preview_html", fake_preview)
    monkeypatch.setattr(visual_tools, "measure_and_extract", fake_measure)
    emitted: list[tuple[str, object]] = []

    class _Emitter:
        async def emit(self, event_type: str, data: object = None) -> None:
            emitted.append((event_type, data))

    ctx = ToolContext(
        run_id="run-1", log=lambda *a: None, session_id="thread-1", emitter=_Emitter()
    )

    async def run() -> None:
        preview_result = await registry.execute(
            "visual_preview", "c1", {"html": "<p>hello</p>"}, ctx
        )
        assert preview_result.ok is True
        data = preview_result.data or {}
        assert data["contentHeight"] == 140
        assert data["screenshotAttached"] is True
        assert data["media"]["mime"] == "image/png"
        assert data["media"]["dataUrl"].startswith("data:image/png;base64,")
        # The base64 bytes never ride in the bounded model-facing text.
        assert "imageBase64" not in preview_result.text
        assert "data:image/png" not in preview_result.text

        invalid = await registry.execute(
            "visual_preview", "c2", {"html": "<div style='height:100vh'>x</div>"}, ctx
        )
        assert invalid.ok is True
        assert (invalid.data or {}).get("ok") is False
        assert "Viewport-height units" in invalid.text

        render_result = await registry.execute(
            "visual_render",
            "c3",
            {"html": "<p>hello</p>", "title": "Hello", "provenance": "illustrative"},
            ctx,
        )
        assert render_result.ok is True
        render_data = render_result.data or {}
        ref = render_data["visualRender"]
        assert ref["title"] == "Hello"
        assert ref["url"].startswith(f"/api/visuals/{ref['attachmentId']}?sig=")
        assert store.get(ref["attachmentId"]) is not None
        assert store.read_text_sidecar(ref["attachmentId"]) == "Published text"
        assert any(
            event == "visual.published"
            and isinstance(payload, dict)
            and payload.get("visualRender", {}).get("attachmentId") == ref["attachmentId"]
            for event, payload in emitted
        )

    asyncio.run(run())


def test_visual_path_is_confined_to_bound_workspace(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    inside = workspace / "card.html"
    inside.write_text("<!doctype html><html><body>inside</body></html>", encoding="utf-8")
    outside = tmp_path / "outside.html"
    outside.write_text("<!doctype html><html><body>secret</body></html>", encoding="utf-8")

    no_ws = ToolContext(run_id="r", log=lambda *a: None)
    with pytest.raises(visual_tools.VisualValidationError, match="bound workspace"):
        visual_tools._load_html(None, str(inside), no_ws)

    ctx = ToolContext(
        run_id="r", log=lambda *a: None, workspace=types.SimpleNamespace(root=workspace)
    )
    assert "inside" in visual_tools._load_html(None, str(inside), ctx)
    with pytest.raises(visual_tools.VisualValidationError, match="escapes"):
        visual_tools._load_html(None, str(outside), ctx)


def test_visual_router_enforces_csp_and_signed_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from harness.routers import visuals as visuals_router

    store = VisualArtifactStore(storage=LocalArtifactStorage(root=tmp_path))
    rec = store.save_visual(
        html="<!doctype html><html><body><p>signed visual</p></body></html>",
        title="Signed",
        height=200,
        thread_id="thread-1",
        run_id="run-1",
        text_sidecar="secret sidecar text",
    )
    monkeypatch.setattr(visuals_router, "get_visual_store", lambda: store)
    app = FastAPI()
    app.include_router(visuals_router.router)
    client = TestClient(app)

    sig, exp = store.sign(rec.attachment_id)
    assert client.get(f"/visuals/{rec.attachment_id}/text").status_code == 422
    assert client.get(f"/visuals/{rec.attachment_id}/text?sig=bad&exp={exp}").status_code == 403
    text = client.get(f"/visuals/{rec.attachment_id}/text?sig={sig}&exp={exp}")
    assert text.status_code == 200 and text.text == "secret sidecar text"

    page = client.get(f"/visuals/{rec.attachment_id}?sig={sig}&exp={exp}")
    assert page.status_code == 200
    csp = page.headers["content-security-policy"]
    for directive in (
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "connect-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "sandbox",
    ):
        assert directive in csp

    refreshed = client.get(f"/visuals/{rec.attachment_id}/refresh")
    assert refreshed.status_code == 200
    assert refreshed.json()["visualRender"]["url"].startswith(
        f"/api/visuals/{rec.attachment_id}?sig="
    )


@pytest.mark.skipif(find_chrome_executable() is None, reason="No Chrome/Chromium executable installed")
def test_headless_chrome_cdp_preview_and_measure() -> None:
    from harness.visuals.renderer import measure_and_extract, preview_html

    html = (
        "<style>body{font-family:sans-serif}</style>"
        "<div style='padding:16px'><h1>CDP Test</h1><p>hello world</p>"
        "<script>console.error('boom')</script></div>"
    )

    async def run() -> None:
        preview = await preview_html(html, width=728, appearance="dark")
        assert preview.available is True, preview.reason
        assert preview.png_base64 and len(preview.png_base64) > 100
        assert preview.captured_height == preview.content_height
        assert preview.content_height < 400  # intrinsic content, not the 800px viewport
        assert any("boom" in message for message in preview.console_messages)

        measured = await measure_and_extract(html, appearance="dark")
        assert measured.available is True, measured.reason
        assert [entry["width"] for entry in measured.heights] == [320, 375, 430, 520, 640, 728, 860, 1000, 1144]
        assert all(entry["height"] < 400 for entry in measured.heights)
        assert "CDP Test" in measured.text_sidecar

    asyncio.run(run())
