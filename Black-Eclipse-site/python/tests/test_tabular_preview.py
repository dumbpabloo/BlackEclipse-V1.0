"""Tests for inline tabular/Office file previews (.xlsx, .csv, .tsv, .parquet, .docx, .pptx)."""

from __future__ import annotations

import io
import os
import tempfile

import pytest

from harness.artifacts.content import INLINE_PREVIEW_KINDS, preview_kind
from harness.artifacts.model import ArtifactCategory
from harness.documents.tabular_preview import MAX_PREVIEW_FILE_BYTES, preview_file_bytes


def _make_xlsx_bytes() -> bytes:
    openpyxl = pytest.importorskip("openpyxl")
    wb = openpyxl.Workbook()
    ws1 = wb.active
    ws1.title = "Summary"
    ws1.append(["Symbol", "Price", "Change"])
    ws1.append(["AAPL", 242.5, 1.25])
    ws1.append(["MSFT", 418.0, -0.5])
    ws1.append(["NVDA", 135.75, 3.1])

    ws2 = wb.create_sheet("Notes")
    ws2.append(["Item", "Comment"])
    ws2.append(["Q4", "Strong earnings"])

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_xlsx_multi_sheet_and_pagination():
    data = _make_xlsx_bytes()
    first = preview_file_bytes("model.xlsx", data, offset=0, limit=2)
    assert first["kind"] == "spreadsheet"
    assert first["format"] == "xlsx"
    assert [s["name"] for s in first["sheets"]] == ["Summary", "Notes"]
    assert first["activeSheet"] == "Summary"
    assert first["columns"] == ["Symbol", "Price", "Change"]
    assert first["rows"] == [["AAPL", 242.5, 1.25], ["MSFT", 418.0, -0.5]]
    assert first["totalRows"] == 3
    assert first["truncated"] is True

    page2 = preview_file_bytes("model.xlsx", data, offset=2, limit=2)
    assert page2["rows"] == [["NVDA", 135.75, 3.1]]
    assert page2["truncated"] is False

    second_sheet = preview_file_bytes("model.xlsx", data, sheet="Notes")
    assert second_sheet["activeSheet"] == "Notes"
    assert second_sheet["columns"] == ["Item", "Comment"]
    assert second_sheet["rows"] == [["Q4", "Strong earnings"]]


def test_csv_quoted_commas_bom_and_tsv():
    csv_bytes = '\ufeffSymbol,Company,Price\nAAPL,"Apple, Inc.",242.50\nMSFT,"Microsoft Corp.",418.00\n'.encode("utf-8")
    out = preview_file_bytes("quotes.csv", csv_bytes)
    assert out["kind"] == "spreadsheet"
    assert out["format"] == "csv"
    assert out["columns"] == ["Symbol", "Company", "Price"]
    assert out["rows"] == [["AAPL", "Apple, Inc.", "242.50"], ["MSFT", "Microsoft Corp.", "418.00"]]

    tsv_bytes = b"Symbol\tSector\nAAPL\tTech\nXOM\tEnergy\n"
    tsv = preview_file_bytes("sectors.tsv", tsv_bytes)
    assert tsv["format"] == "tsv"
    assert tsv["columns"] == ["Symbol", "Sector"]
    assert tsv["rows"] == [["AAPL", "Tech"], ["XOM", "Energy"]]


def test_parquet_preview():
    duckdb = pytest.importorskip("duckdb")
    tmp = tempfile.NamedTemporaryFile(suffix=".parquet", delete=False)
    tmp.close()
    try:
        con = duckdb.connect(":memory:")
        con.execute(
            f"COPY (SELECT * FROM (VALUES ('AAPL', 242.5), ('MSFT', 418.0), ('NVDA', 135.75)) AS t(symbol, price)) "
            f"TO '{tmp.name.replace(chr(92), '/')}' (FORMAT PARQUET)"
        )
        con.close()
        with open(tmp.name, "rb") as f:
            raw = f.read()
    finally:
        os.unlink(tmp.name)

    out = preview_file_bytes("bars.parquet", raw, offset=1, limit=2)
    assert out["kind"] == "spreadsheet"
    assert out["format"] == "parquet"
    assert out["columns"] == ["symbol", "price"]
    assert out["totalRows"] == 3
    assert len(out["rows"]) == 2
    assert out["rows"][0][0] == "MSFT"


def test_docx_and_pptx_previews():
    docx = pytest.importorskip("docx")
    d = docx.Document()
    d.add_heading("Executive Summary", level=1)
    d.add_paragraph("Revenue grew 18% YoY.")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text = "Metric"
    t.cell(0, 1).text = "Value"
    t.cell(1, 0).text = "EPS"
    t.cell(1, 1).text = "6.42"
    dbuf = io.BytesIO()
    d.save(dbuf)
    doc_out = preview_file_bytes("memo.docx", dbuf.getvalue())
    assert doc_out["kind"] == "office_doc"
    assert doc_out["blocks"][0] == {"type": "heading", "level": 1, "text": "Executive Summary"}
    assert doc_out["blocks"][1]["text"] == "Revenue grew 18% YoY."
    assert doc_out["blocks"][2]["type"] == "table"

    pptx = pytest.importorskip("pptx")
    prs = pptx.Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "Q4 Outlook"
    slide.placeholders[1].text = "Guidance raised"
    pbuf = io.BytesIO()
    prs.save(pbuf)
    ppt_out = preview_file_bytes("deck.pptx", pbuf.getvalue())
    assert ppt_out["kind"] == "office_slides"
    assert ppt_out["slideCount"] == 1
    assert ppt_out["slides"][0]["title"] == "Q4 Outlook"
    assert "Guidance raised" in ppt_out["slides"][0]["texts"][0]


def test_legacy_xls_corrupt_xlsx_and_size_limit():
    xls = preview_file_bytes("legacy.xls", b"\xd0\xcf\x11\xe0")
    assert xls["kind"] == "unsupported"
    assert "xls" in xls["reason"].lower()

    bad = preview_file_bytes("broken.xlsx", b"not a zip")
    assert bad["kind"] == "error"

    huge = preview_file_bytes("huge.csv", b"a" * (MAX_PREVIEW_FILE_BYTES + 1))
    assert huge["kind"] == "unsupported"
    assert "too large" in huge["reason"].lower()


def test_artifact_preview_kind_classifies_spreadsheets_and_office():
    assert preview_kind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ArtifactCategory.SPREADSHEET, "model.xlsx") == "spreadsheet"
    assert preview_kind("application/octet-stream", ArtifactCategory.DATASET, "bars.parquet") == "spreadsheet"
    assert preview_kind("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ArtifactCategory.DOCUMENT, "memo.docx") == "office_doc"
    assert preview_kind("application/vnd.openxmlformats-officedocument.presentationml.presentation", ArtifactCategory.PRESENTATION, "deck.pptx") == "office_slides"
    assert preview_kind("text/csv", ArtifactCategory.DATASET, "data.csv") == "table"
    for k in ("spreadsheet", "office_doc", "office_slides"):
        assert k in INLINE_PREVIEW_KINDS
