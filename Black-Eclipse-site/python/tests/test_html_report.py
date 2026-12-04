"""W11: self-contained HTML reports, escaping and deliverable verification."""

from __future__ import annotations

import json
import re

import pytest

from harness.documents.html_report import (
    MAX_EMBEDDED_BYTES,
    HtmlReportError,
    build_html_report,
)
from harness.documents.reporting import build_report, report_extension, report_mime
from harness.documents.verify import verify_bytes


def _blocks() -> list[dict]:
    return [
        {"type": "heading", "level": 1, "text": "Executive summary"},
        {"type": "paragraph", "text": "Revenue grew 12% on a constant-currency basis."},
        {"type": "metrics", "items": [
            {"label": "Revenue", "value": "$1.24B", "delta": "+12.0%", "tone": "up"},
            {"label": "Margin", "value": "31.2%", "delta": "-40bps", "tone": "down"},
        ]},
        {"type": "table", "caption": "Segment revenue", "headers": ["Segment", "FY24"],
         "rows": [["Cloud", 820], ["Devices", 420]]},
        {"type": "chart", "title": "Revenue by quarter", "kind": "bar",
         "labels": ["Q1", "Q2", "Q3", "Q4"], "values": [280, 300, 320, 340], "unit": "$M"},
        {"type": "sources", "items": [
            {"label": "FY24 10-K", "asOf": "2026-02-14", "url": "https://www.sec.gov/filing"},
            {"label": "Eclipse computed DCF", "note": "inputs listed above"},
        ]},
        {"type": "heading", "level": 2, "text": "Assumptions and limitations"},
        {"type": "bullets", "items": ["Mid-year discounting", "No cash sweep modelled"]},
    ]


def test_a_full_html_report_is_self_contained_and_printable():
    data = build_report(
        "html", title="Acme FY24 Review", subtitle="Prepared for the board",
        blocks=_blocks(), data={"revenue": 1240, "cloud": 820}, as_of="2026-11-29",
    )
    text = data.decode("utf-8")
    assert text.lstrip().lower().startswith("<!doctype html>")
    assert "Content-Security-Policy" in text
    assert "@media print" in text
    assert "--accent" in text and "var(--accent)" in text
    assert "<svg" in text and "<rect" in text
    assert "As of 2026-11-29" in text
    assert "FY24 10-K" in text
    assert "Assumptions and limitations" in text
    assert "<script" not in text.lower()
    assert re.search(r'href\s*=\s*"https://', text) is None  # CDN not opted in
    template = re.search(r'<template[^>]*id="eclipse-data"[^>]*>(.*?)</template>', text, re.S)
    assert template is not None
    assert json.loads(template.group(1)) == {"cloud": 820, "revenue": 1240}


def test_script_markup_in_content_is_escaped_not_executed():
    data = build_html_report(
        title="<script>alert('title')</script>",
        blocks=[
            {"type": "paragraph", "text": "<script>alert(1)</script>"},
            {"type": "paragraph", "text": '<img src=x onerror="alert(2)">'},
            {"type": "table", "headers": ["<b>H</b>"], "rows": [["<iframe src=//evil>"]]},
        ],
    )
    text = data.decode("utf-8")
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in text
    assert "&lt;img" in text and "&lt;iframe" in text
    assert "<script>alert" not in text
    assert "<img" not in text and "<iframe" not in text
    assert "<b>H</b>" not in text


def test_embedded_data_over_the_limit_is_a_named_error():
    oversized = {"blob": "x" * (MAX_EMBEDDED_BYTES + 1)}
    with pytest.raises(HtmlReportError) as caught:
        build_html_report(title="Too big", data=oversized)
    assert caught.value.code == "REPORT_EMBEDDED_DATA_TOO_LARGE"
    assert str(MAX_EMBEDDED_BYTES) in caught.value.message


def test_source_links_need_the_explicit_cdn_opt_in():
    blocks = [{"type": "sources", "items": [
        {"label": "SEC", "url": "https://www.sec.gov/filing"},
        {"label": "CDN ok", "url": "https://cdn.jsdelivr.net/npm/chart.js"},
        {"label": "Plain http", "url": "http://example.com/x"},
    ]}]
    default = build_html_report(title="Sources", blocks=blocks).decode("utf-8")
    assert "href=" not in default
    assert "https://cdn.jsdelivr.net" in default  # still readable as text

    opted = build_html_report(title="Sources", blocks=blocks, allow_cdn=True).decode("utf-8")
    assert 'href="https://cdn.jsdelivr.net/npm/chart.js"' in opted
    assert 'href="https://www.sec.gov/filing"' not in opted
    assert 'href="http://example.com/x"' not in opted


def test_a_generated_report_passes_deliverable_verification():
    data = build_html_report(
        title="Verified", blocks=_blocks(), data={"ok": True}, as_of="2026-11-29",
    )
    result = verify_bytes(data, "verified.html")
    checks = {check["id"]: check["status"] for check in result["checks"]}
    assert result["format"] == "html"
    assert result["status"] == "ok"
    assert checks["html.doctype"] == "pass"
    assert checks["html.csp"] == "pass"
    assert checks["html.print"] == "pass"
    assert checks["html.scripts"] == "pass"
    assert checks["html.external"] == "pass"
    assert checks["html.data"] == "pass"
    assert checks["render"] == "pass"


def test_verification_fails_a_script_external_asset_or_missing_csp():
    scripted = b"<!doctype html><html><head><meta charset='utf-8'><style>@media print{}</style></head><body><script>alert(1)</script><p>Hello there readable text</p></body></html>"
    result = verify_bytes(scripted, "bad.html")
    checks = {check["id"]: check["status"] for check in result["checks"]}
    assert checks["html.scripts"] == "fail"
    assert checks["html.csp"] == "fail"
    assert result["status"] == "fail"

    external = build_html_report(title="X", blocks=[{"type": "paragraph", "text": "Readable body text for the check."}])
    external = external.replace(b"</main>", b'<img src="http://example.com/x.png"></main>')
    checks = {check["id"]: check["status"] for check in verify_bytes(external, "x.html")["checks"]}
    assert checks["html.external"] == "fail"


def test_a_long_report_gets_a_linked_table_of_contents():
    blocks = [
        {"type": "heading", "text": "Summary", "level": 1},
        {"type": "heading", "text": "Revenue", "level": 2},
        {"type": "heading", "text": "Risks", "level": 2},
        {"type": "paragraph", "text": "Body"},
    ]
    data = build_html_report(title="Long", blocks=blocks).decode("utf-8")
    assert 'class="toc"' in data
    assert 'href="#' in data
    # The anchor on the heading and the link in the contents agree.
    assert re.search(r"<h[1-3] id=\"([^\"]+)\"", data)
    assert re.search(r'href="#[^"]+"', data)


def test_numeric_table_columns_are_right_aligned():
    data = build_html_report(title="Numbers", blocks=[
        {"type": "table", "headers": ["Segment", "FY24"],
         "rows": [["Cloud", "820"], ["Devices", "420"]]},
    ]).decode("utf-8")
    assert '<td class="num">820</td>' in data
    assert '<td class="num">420</td>' in data
    assert '<td class="">Cloud</td>' in data


def test_html_report_names_its_extension_and_mime_type():
    assert report_extension("html") == "html"
    assert report_mime("html") == "text/html"


def test_website_alias_builds_the_same_self_contained_html():
    data = build_report("website", title="Acme site", blocks=[
        {"type": "paragraph", "text": "Readable body text for the website."},
    ])
    assert data.lstrip().lower().startswith(b"<!doctype html>")
    assert report_extension("website") == "html"
    assert report_mime("site") == "text/html"


def test_the_report_tool_registers_an_html_artifact(monkeypatch):
    import asyncio

    from harness.documents import report_tools
    from harness.tools import ToolContext

    captured = {}

    class _Artifact:
        id = "art_html"
        name = "acme.html"
        size_bytes = 0

        def model_dump(self, **_: object) -> dict:
            return {"id": self.id, "name": self.name}

    class _Service:
        def register_bytes(self, data, **kwargs):
            captured.update(kwargs)
            captured["bytes"] = data
            return _Artifact()

    monkeypatch.setattr(report_tools, "_service", lambda ctx: _Service())
    monkeypatch.setattr(report_tools, "publish_copy", lambda data, name, save_to: ("/tmp/acme.html", ""))
    ctx = ToolContext(run_id="run_html", log=lambda *_: None)
    text, payload = asyncio.run(report_tools._report(
        {"title": "Acme", "format": "html", "blocks": _blocks(), "data": {"x": 1}, "asOf": "2026-11-29"},
        ctx,
    ))
    assert payload["format"] == "html"
    assert payload["mimeType"] == "text/html"
    assert payload["path"] == "/tmp/acme.html"
    assert captured["mime_type"] == "text/html"
    assert captured["bytes"][:15].lower() == b"<!doctype html>"
    assert "artifact" in payload and payload["artifact"]["id"] == "art_html"
    assert "ACME" not in text  # sanity: the summary uses the stored name
