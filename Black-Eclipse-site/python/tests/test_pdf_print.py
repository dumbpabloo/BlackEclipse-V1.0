"""The designed HTML report is what becomes the PDF.

These tests exercise the browser print path. They skip honestly when no
Chromium is present: a missing renderer must never masquerade as a pass.
"""

from __future__ import annotations

import asyncio

import pytest

from harness.documents.pdf_print import renderer_available, renderer_description
from harness.documents.reporting import build_report_async

BLOCKS = [
    {"type": "heading", "text": "Executive summary", "level": 1},
    {"type": "paragraph", "text": "Revenue grew 12% on a constant-currency basis."},
    {"type": "metrics", "items": [
        {"label": "Revenue", "value": "$1.24B", "delta": "+12.0%", "tone": "up"},
        {"label": "Margin", "value": "31.2%", "delta": "-40bps", "tone": "down"},
    ]},
    {"type": "chart", "title": "Revenue by quarter", "kind": "bar",
     "labels": ["Q1", "Q2", "Q3", "Q4"], "values": [280, 300, 320, 340], "unit": "$M"},
    {"type": "heading", "text": "Sources", "level": 2},
    {"type": "sources", "items": [{"label": "FY24 10-K", "asOf": "2026-02-14"}]},
]


def _pdf_text(pdf: bytes) -> str:
    pdfium = pytest.importorskip("pypdfium2")
    document = pdfium.PdfDocument(pdf)
    return "\n".join(page.get_textpage().get_text_range() for page in document)


def _footer_available() -> bool:
    """Only the Playwright engine renders the page-number footer template.

    The Chromium CLI fallback prints without a footer, so it must not be asked
    to satisfy a footer assertion.
    """
    return renderer_description() == "Playwright Chromium"


footer_supported = pytest.mark.skipif(
    not _footer_available(), reason="page-number footer needs Playwright Chromium",
)


@pytest.mark.skipif(not renderer_available(), reason="no Chromium PDF engine available")
def test_pdf_is_printed_from_the_designed_html_with_rich_blocks():
    pdf = asyncio.run(build_report_async(
        "pdf", title="Acme FY24 Review", subtitle="Prepared for the board",
        blocks=BLOCKS, as_of="2026-11-29", footer="Eclipse Research",
    ))
    assert pdf.startswith(b"%PDF-")
    assert len(pdf) > 5_000
    text = _pdf_text(pdf)
    # The blocks the Matplotlib writer used to drop must be in the PDF now.
    assert "Revenue by quarter" in text
    assert "FY24 10-K" in text
    assert "$1.24B" in text
    assert "31.2%" in text
    assert renderer_description() != "unavailable"


@pytest.mark.skipif(not renderer_available(), reason="no Chromium PDF engine available")
@footer_supported
def test_pdf_has_a_footer_with_page_numbers():
    pdf = asyncio.run(build_report_async(
        "pdf", title="Paged", blocks=[{"type": "paragraph", "text": "Body " * 1200}],
    ))
    document = pytest.importorskip("pypdfium2").PdfDocument(pdf)
    assert len(document) >= 2
    first = document[0].get_textpage().get_text_range()
    assert "1 /" in first
