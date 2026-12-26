"""Unit tests for harness.visuals.validator."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from harness.visuals.validator import (
    VisualValidationError,
    escape_script_end,
    find_viewport_height_units,
    inject_visual_bootstrap,
    read_safe_html_file,
    read_safe_local_image,
    sniff_image_mime,
    validate_html_content,
)


def test_viewport_height_unit_rejection_and_vmin_allowed() -> None:
    bad = """
    <style>
      .hero { height: 100vh; min-height: 50dvh; padding: 2svh 3lvh; gap: 1vmax; margin: 1vb; }
      /* 100vh inside comment is fine */
      .ok::after { content: "100vh"; background: url(http://example.com/100vh.png); height: 10vmin; }
    </style>
    <div style="height: 20vh">x</div>
    """
    hits = [h.lower() for h in find_viewport_height_units(bad)]
    assert "100vh" in hits
    assert "50dvh" in hits
    assert "2svh" in hits
    assert "3lvh" in hits
    assert "1vmax" in hits
    assert "1vb" in hits
    assert "20vh" in hits
    assert not any("vmin" in h for h in hits)

    with pytest.raises(VisualValidationError, match="Viewport-height"):
        validate_html_content(bad)


def test_clean_html_passes_and_bootstrap_injects() -> None:
    html = "<!doctype html><html><head></head><body><p>Hello</p></body></html>"
    assert validate_html_content(html) == html
    wrapped = inject_visual_bootstrap(html, appearance="dark")
    assert "__TAURI_INTERNALS__=undefined" in wrapped
    assert "#be-theme=" in wrapped
    assert "ui/notifications/size-changed" in wrapped
    assert "be/notifications/selection" in wrapped
    assert "be/notifications/open-image" in wrapped
    assert "obj.nonce" in wrapped
    assert "be/notifications/stopped" in wrapped


def test_escape_script_end() -> None:
    assert "<\\/script>" in escape_script_end("const x = '</SCRIPT>';")


def test_sniff_image_magic_bytes() -> None:
    assert sniff_image_mime(b"\x89PNG\r\n\x1a\nrest") == "image/png"
    assert sniff_image_mime(b"\xff\xd8\xffrest") == "image/jpeg"
    assert sniff_image_mime(b"GIF89a...") == "image/gif"
    assert sniff_image_mime(b"RIFF1234WEBP...") == "image/webp"
    assert sniff_image_mime(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>") == "image/svg+xml"
    assert sniff_image_mime(b"not an image") is None


def test_local_html_and_image_safety(tmp_path: Path) -> None:
    good = tmp_path / "card.html"
    good.write_text("<!doctype html><html><body>ok</body></html>", encoding="utf-8")
    assert "ok" in read_safe_html_file(str(good), root=tmp_path)

    bad_ext = tmp_path / "card.txt"
    bad_ext.write_text("<!doctype html><html><body>ok</body></html>", encoding="utf-8")
    with pytest.raises(VisualValidationError, match="\\.html"):
        read_safe_html_file(str(bad_ext), root=tmp_path)

    no_header = tmp_path / "frag.html"
    no_header.write_text("<div>fragment</div>", encoding="utf-8")
    with pytest.raises(VisualValidationError, match="doctype"):
        read_safe_html_file(str(no_header), root=tmp_path)

    img = tmp_path / "chart.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
    data, mime = read_safe_local_image(str(img), root=tmp_path)
    assert mime == "image/png"
    assert data.startswith(b"\x89PNG")

    # Hard-link rejection
    hard = tmp_path / "hard.png"
    os.link(img, hard)
    with pytest.raises(VisualValidationError, match="Hard-linked"):
        read_safe_local_image(str(hard), root=tmp_path)
