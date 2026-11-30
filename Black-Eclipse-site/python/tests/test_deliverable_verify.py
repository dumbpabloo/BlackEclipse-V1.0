from __future__ import annotations

import asyncio
import io
from types import SimpleNamespace

from harness.documents.verify import _verify, register_deliverable_verify_tool, verify_bytes
from harness.tools import ToolRegistry


def _pdf() -> bytes:
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def _docx(paragraph: str = "") -> bytes:
    import docx

    document = docx.Document()
    if paragraph:
        document.add_paragraph(paragraph)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _xlsx(rows: list[list[object]]) -> bytes:
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _pptx(text: str = "") -> bytes:
    from pptx import Presentation
    from pptx.util import Inches

    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    if text:
        box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
        box.text_frame.text = text
    buffer = io.BytesIO()
    presentation.save(buffer)
    return buffer.getvalue()


def _status(result, check_id: str) -> str:
    return next(check["status"] for check in result["checks"] if check["id"] == check_id)


def test_pdf_pages_and_missing_text_layer():
    result = verify_bytes(_pdf(), "memo.pdf", render=False)
    assert result["format"] == "pdf"
    assert result["summary"]["pages"] == 1
    assert _status(result, "pdf.pages") == "pass"
    assert _status(result, "pdf.text") == "warn"
    assert result["status"] == "warn"


def test_xlsx_values_only_is_a_warning():
    result = verify_bytes(_xlsx([["Revenue", 100], ["Cost", 40]]), "model.xlsx", render=False)
    assert result["format"] == "xlsx"
    assert _status(result, "xlsx.formulas") == "warn"
    assert "table of values" in next(
        check["detail"] for check in result["checks"] if check["id"] == "xlsx.formulas"
    )
    assert result["summary"]["formulaCells"] == 0


def test_xlsx_formula_and_error_cells():
    result = verify_bytes(
        _xlsx([["Revenue", 100], ["Next", "=B1+1"], ["Broken", "#REF!"]]),
        "model.xlsx",
        render=False,
    )
    assert result["summary"]["formulaCells"] == 1
    assert _status(result, "xlsx.errors") == "fail"
    assert result["status"] == "fail"


def test_docx_content_and_empty_document():
    good = verify_bytes(_docx("A real paragraph."), "memo.docx", render=False)
    assert _status(good, "docx.content") == "pass"
    assert good["summary"]["paragraphs"] == 1

    empty = verify_bytes(_docx(), "empty.docx", render=False)
    assert _status(empty, "docx.content") == "fail"
    assert empty["status"] == "fail"


def test_pptx_content_and_empty_slide():
    good = verify_bytes(_pptx("One claim per slide."), "deck.pptx", render=False)
    assert _status(good, "pptx.slides") == "pass"
    assert _status(good, "pptx.content") == "pass"

    empty = verify_bytes(_pptx(), "blank.pptx", render=False)
    assert _status(empty, "pptx.content") == "warn"


def test_render_can_be_disabled_and_is_never_a_fake_pass():
    result = verify_bytes(_pdf(), "memo.pdf", render=False)
    assert _status(result, "render") == "warn"
    assert result["images"] == []


def test_empty_and_unsupported_inputs_fail():
    assert verify_bytes(b"", "nothing.pdf")["status"] == "fail"
    unsupported = verify_bytes(b"hello", "notes.txt", render=False)
    assert unsupported["status"] == "fail"
    assert _status(unsupported, "format") == "fail"


def test_register_deliverable_verify_tool():
    registry = ToolRegistry()
    added = register_deliverable_verify_tool(registry)
    assert added == ["deliverable_verify"]
    definition = registry.get("deliverable_verify")
    assert definition is not None
    assert definition.permission == "read"


def test_authoring_registration_includes_verify():
    from harness.documents.tools import register_document_authoring_tools

    registry = ToolRegistry()
    added = register_document_authoring_tools(registry)
    assert "deliverable_verify" in added
    assert registry.get("deliverable_verify") is not None


def test_handler_reads_an_artifact_and_reports_the_failure():
    data = _xlsx([["Revenue", 100], ["Broken", "#REF!"]])

    class _Service:
        def get(self, artifact_id, owner_id=None):
            assert artifact_id == "art_1"
            return SimpleNamespace(name="model.xlsx", id="art_1")

        def open_content(self, artifact_id, owner_id=None):
            assert artifact_id == "art_1"
            return io.BytesIO(data), SimpleNamespace(name="model.xlsx", id="art_1")

    ctx = SimpleNamespace(
        workspace_id="local",
        artifact_service=_Service(),
        run_id="run_1",
        user_id="local",
        session_id=None,
    )
    text, payload = asyncio.run(_verify({"artifactId": "art_1", "render": False}, ctx))
    assert "FAILED verification" in text
    assert payload["status"] == "fail"
    assert payload["format"] == "xlsx"
