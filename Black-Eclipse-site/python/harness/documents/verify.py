"""Deliverable verification - the render-and-look gate for a produced file.

A document that opens is not a document that reads. This module gives the agent
one deterministic call that answers the questions a renderer can answer and a
schema cannot: does the PDF have pages and text, does the workbook contain live
formulas or only values, are there formula errors, did the deck keep a slide
without content, and can the first page/slide/sheet be rasterized so the model
can actually look at it.

It is read-only. It never edits the file, never repairs it, and never claims a
render it did not perform: a missing renderer is reported as `unavailable` with
the reason, not as a pass.

The workbook check is deliberately blunt about values-only files. A spreadsheet
delivered as a table of numbers is a defect when the user asked for a model, so
that is a `warn` naming the count, and a formula cell with no cached value is a
`warn` (the file may still calculate in Excel; the preview cannot show it).
"""

from __future__ import annotations

import hashlib
import html as html_module
import io
import re
import zipfile
from typing import Any, Optional

from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .authoring import DocumentError
from .edit.apply import detect_format
from .edit.tools import _read_artifact, _read_path, _read_session

MAX_BYTES = 256 * 1024 * 1024
MAX_PAGES = 5
_FORMULA_ERRORS = ("#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#N/A", "#NUM!", "#NULL!")


def _check(checks: list[dict[str, Any]], ident: str, status: str, detail: str) -> None:
    checks.append({"id": ident, "status": status, "detail": detail})


def _zip_parts(data: bytes) -> set[str]:
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        return set(package.namelist())


def _pdf(data: bytes, checks: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    try:
        from pypdf import PdfReader  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        _check(checks, "pdf.reader", "unavailable", f"pypdf is not installed: {exc}")
        return
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        _check(checks, "pdf.open", "fail", f"the PDF could not be opened: {exc}")
        return
    try:
        pages = len(reader.pages)
    except Exception as exc:  # noqa: BLE001 - an encrypted/broken page tree
        _check(checks, "pdf.pages", "fail", f"the PDF page tree could not be read: {exc}")
        return
    summary["pages"] = pages
    if pages <= 0:
        _check(checks, "pdf.pages", "fail", "the PDF has no pages")
        return
    _check(checks, "pdf.pages", "pass", f"{pages} page(s)")
    if getattr(reader, "is_encrypted", False):
        _check(checks, "pdf.encrypted", "warn", "the PDF is encrypted; text extraction may be limited")
    sample = min(pages, MAX_PAGES)
    text = ""
    for index in range(sample):
        try:
            text += reader.pages[index].extract_text() or ""
        except Exception:  # noqa: BLE001 - one unreadable page must not hide the rest
            continue
    summary["textChars"] = len(text.strip())
    if text.strip():
        _check(checks, "pdf.text", "pass", f"{len(text.strip())} character(s) in the first {sample} page(s)")
    else:
        _check(
            checks,
            "pdf.text",
            "warn",
            "no text layer in the first page(s); this may be a scan or an image-only export",
        )


def _docx(data: bytes, checks: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    try:
        parts = _zip_parts(data)
    except Exception as exc:  # noqa: BLE001
        _check(checks, "docx.package", "fail", f"not a readable OOXML package: {exc}")
        return
    required = {"[Content_Types].xml", "word/document.xml"}
    missing = sorted(required - parts)
    if missing:
        _check(checks, "docx.package", "fail", f"missing required part(s): {', '.join(missing)}")
        return
    _check(checks, "docx.package", "pass", "OOXML package is readable")
    try:
        import docx  # noqa: PLC0415

        document = docx.Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        _check(checks, "docx.parse", "fail", f"the Word document could not be parsed: {exc}")
        return
    paragraphs = len(document.paragraphs)
    tables = len(document.tables)
    summary.update({"paragraphs": paragraphs, "tables": tables})
    if paragraphs == 0 and tables == 0:
        _check(checks, "docx.content", "fail", "the document has no paragraphs and no tables")
    else:
        _check(checks, "docx.content", "pass", f"{paragraphs} paragraph(s), {tables} table(s)")


def _xlsx(data: bytes, checks: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    try:
        parts = _zip_parts(data)
    except Exception as exc:  # noqa: BLE001
        _check(checks, "xlsx.package", "fail", f"not a readable OOXML package: {exc}")
        return
    required = {"[Content_Types].xml", "xl/workbook.xml"}
    missing = sorted(required - parts)
    if missing:
        _check(checks, "xlsx.package", "fail", f"missing required part(s): {', '.join(missing)}")
        return
    _check(checks, "xlsx.package", "pass", "OOXML package is readable")
    try:
        from openpyxl import load_workbook  # noqa: PLC0415

        formulas = load_workbook(io.BytesIO(data), data_only=False)
        values = load_workbook(io.BytesIO(data), data_only=True)
    except Exception as exc:  # noqa: BLE001
        _check(checks, "xlsx.parse", "fail", f"the workbook could not be parsed: {exc}")
        return
    sheets = list(formulas.worksheets)
    summary["sheets"] = len(sheets)
    if not sheets:
        _check(checks, "xlsx.sheets", "fail", "the workbook has no sheets")
        return
    _check(checks, "xlsx.sheets", "pass", f"{len(sheets)} sheet(s): {', '.join(s.title for s in sheets[:8])}")
    formula_cells = 0
    uncached = 0
    errors: list[str] = []
    numeric = 0
    for sheet in sheets:
        cached = values[sheet.title] if sheet.title in values.sheetnames else None
        for row in sheet.iter_rows():
            for cell in row:
                if cell.data_type == "f":
                    formula_cells += 1
                    cached_cell = cached[cell.coordinate] if cached is not None else None
                    if cached_cell is None or cached_cell.value is None:
                        uncached += 1
                if isinstance(cell.value, str) and any(marker in cell.value for marker in _FORMULA_ERRORS):
                    errors.append(f"{sheet.title}!{cell.coordinate}={cell.value}")
                if isinstance(cell.value, (int, float)):
                    numeric += 1
    summary.update({"formulaCells": formula_cells, "uncachedFormulas": uncached, "numericCells": numeric})
    if errors:
        _check(checks, "xlsx.errors", "fail", f"{len(errors)} formula error cell(s): {', '.join(errors[:5])}")
    else:
        _check(checks, "xlsx.errors", "pass", "no formula error values")
    if formula_cells == 0:
        _check(
            checks,
            "xlsx.formulas",
            "warn",
            "the workbook has no formulas; it is a table of values, not a live model",
        )
    else:
        _check(checks, "xlsx.formulas", "pass", f"{formula_cells} formula cell(s)")
        if uncached:
            _check(
                checks,
                "xlsx.cache",
                "warn",
                f"{uncached} formula cell(s) have no cached value; Excel can recalculate, but a preview cannot show them",
            )


def _pptx(data: bytes, checks: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    try:
        parts = _zip_parts(data)
    except Exception as exc:  # noqa: BLE001
        _check(checks, "pptx.package", "fail", f"not a readable OOXML package: {exc}")
        return
    required = {"[Content_Types].xml", "ppt/presentation.xml"}
    missing = sorted(required - parts)
    if missing:
        _check(checks, "pptx.package", "fail", f"missing required part(s): {', '.join(missing)}")
        return
    _check(checks, "pptx.package", "pass", "OOXML package is readable")
    try:
        from pptx import Presentation  # noqa: PLC0415

        presentation = Presentation(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        _check(checks, "pptx.parse", "fail", f"the deck could not be parsed: {exc}")
        return
    slides = list(presentation.slides)
    summary["slides"] = len(slides)
    if not slides:
        _check(checks, "pptx.slides", "fail", "the deck has no slides")
        return
    _check(checks, "pptx.slides", "pass", f"{len(slides)} slide(s)")
    empty = []
    for index, slide in enumerate(slides, start=1):
        text = " ".join(
            [shape.text.strip() for shape in slide.shapes if hasattr(shape, "text") and shape.text and shape.text.strip()]
            + ["visual" for shape in slide.shapes if getattr(shape, "has_table", False) or getattr(shape, "has_chart", False) or shape.shape_type == 13]
        )
        if not text:
            empty.append(index)
    if empty:
        _check(checks, "pptx.content", "warn", f"slide(s) with no text: {', '.join(map(str, empty[:8]))}")
    else:
        _check(checks, "pptx.content", "pass", "every slide carries text")


def _html(data: bytes, checks: list[dict[str, Any]], summary: dict[str, Any]) -> None:
    """Check a self-contained HTML report without executing anything in it."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        _check(checks, "html.encoding", "fail", f"the HTML is not UTF-8: {exc}")
        return
    _check(checks, "html.encoding", "pass", "UTF-8")
    summary["bytes"] = len(data)

    lowered = text.lower()
    if not lowered.lstrip().startswith("<!doctype html>"):
        _check(checks, "html.doctype", "fail", "the document has no HTML5 doctype")
    else:
        _check(checks, "html.doctype", "pass", "HTML5 doctype")
    if "charset" not in lowered:
        _check(checks, "html.charset", "fail", "no character-set declaration")
    else:
        _check(checks, "html.charset", "pass", "charset declared")
    if "content-security-policy" not in lowered:
        _check(checks, "html.csp", "fail", "no Content-Security-Policy meta")
    else:
        _check(checks, "html.csp", "pass", "Content-Security-Policy present")
    if "@media print" not in lowered:
        _check(checks, "html.print", "fail", "no print stylesheet (@media print)")
    else:
        _check(checks, "html.print", "pass", "print stylesheet present")

    executable = [
        match.group(0)
        for match in re.finditer(r"<script\b[^>]*>", text, flags=re.IGNORECASE)
        if "application/json" not in match.group(0).lower()
    ]
    if executable:
        _check(checks, "html.scripts", "fail", f"{len(executable)} executable script tag(s)")
    else:
        _check(checks, "html.scripts", "pass", "no executable scripts")
    from .html_report import CDN_HOSTS  # noqa: PLC0415

    def _host(url: str) -> str:
        rest = url.split("://", 1)[-1]
        return rest.split("/", 1)[0].split(":", 1)[0].lower()

    bad_refs: list[str] = []
    external_links = 0
    for attr, value in re.findall(
        r"\b(src|href)\s*=\s*[\"']\s*([^\"']+?)\s*[\"']", text, flags=re.IGNORECASE,
    ):
        lowered_value = value.lower()
        if lowered_value.startswith("javascript:"):
            bad_refs.append(value)
        elif lowered_value.startswith("http://") or lowered_value.startswith("//"):
            bad_refs.append(value)
        elif lowered_value.startswith("https://"):
            if attr.lower() == "src" or _host(value) not in CDN_HOSTS:
                bad_refs.append(value)
            else:
                external_links += 1
    if bad_refs:
        _check(checks, "html.external", "fail", f"disallowed reference(s): {', '.join(bad_refs[:3])}")
    elif external_links:
        _check(checks, "html.external", "pass", f"{external_links} allowlisted source link(s), no external asset")
    else:
        _check(checks, "html.external", "pass", "no external references")

    template = re.search(
        r'<template[^>]*id=["\']eclipse-data["\'][^>]*>(.*?)</template>',
        text, flags=re.IGNORECASE | re.DOTALL,
    )
    if template is None:
        _check(checks, "html.data", "warn", "no embedded data block")
    else:
        import json  # noqa: PLC0415

        raw = html_module.unescape(template.group(1)).strip()
        try:
            json.loads(raw) if raw else None
        except ValueError as exc:
            _check(checks, "html.data", "fail", f"embedded JSON is invalid: {exc}")
        else:
            summary["embeddedBytes"] = len(raw.encode("utf-8"))
            _check(checks, "html.data", "pass", f"embedded JSON parsed ({summary['embeddedBytes']} bytes)")

    visible = re.sub(r"<style\b.*?</style>|<template\b.*?</template>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    visible = re.sub(r"<[^>]+>", " ", visible)
    visible = html_module.unescape(visible)
    if len(" ".join(visible.split())) < 20:
        _check(checks, "html.text", "fail", "the document has almost no readable text")
    else:
        _check(checks, "html.text", "pass", f"{len(' '.join(visible.split()))} visible character(s)")
    _check(checks, "render", "pass", "HTML is reviewed in a browser/sandboxed iframe, not rasterized")


def _render(
    data: bytes,
    fmt: str,
    name: str,
    ctx: Optional[ToolContext],
    checks: list[dict[str, Any]],
    images: list[dict[str, Any]],
    *,
    enabled: bool,
) -> None:
    if not enabled:
        _check(checks, "render", "warn", "render check was disabled by the caller")
        return
    try:
        from ..document_intelligence.render import render_page, renderer_available  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        _check(checks, "render", "unavailable", f"the renderer could not be loaded: {exc}")
        return
    if not renderer_available(fmt):
        _check(
            checks,
            "render",
            "unavailable",
            "no renderer for this format (PDF needs pypdfium2/Pillow; Office needs LibreOffice)",
        )
        return
    store = None
    if ctx is not None:
        try:
            from ..document_intelligence.tools import _asset_store  # noqa: PLC0415

            store = _asset_store(ctx)
        except Exception:  # noqa: BLE001
            store = None
    try:
        rendered = render_page(
            data,
            kind=fmt,
            page_index=0,
            name=name,
            asset_store=store,
            run_id=getattr(ctx, "run_id", None) if ctx is not None else None,
            owner=str(getattr(ctx, "user_id", None) or "local") if ctx is not None else "local",
        )
    except Exception as exc:  # noqa: BLE001
        _check(checks, "render", "unavailable", f"the first page could not be rendered: {exc}")
        return
    _check(checks, "render", "pass", f"rendered page 1 ({rendered.width}x{rendered.height}, {rendered.method})")
    images.append(
        {
            "page": 1,
            "assetId": rendered.asset_id,
            "width": rendered.width,
            "height": rendered.height,
            "method": rendered.method,
            "bytes": len(rendered.data),
        }
    )
    for warning in rendered.warnings:
        _check(checks, "render.store", "warn", warning)


def verify_bytes(
    data: bytes,
    name: str,
    *,
    ctx: Optional[ToolContext] = None,
    render: bool = True,
) -> dict[str, Any]:
    """Verify one deliverable. Pure except for the optional render asset store."""
    if not data:
        return {
            "status": "fail",
            "format": None,
            "name": name,
            "checks": [{"id": "file", "status": "fail", "detail": "the file is empty"}],
            "images": [],
            "summary": {},
        }
    if len(data) > MAX_BYTES:
        return {
            "status": "fail",
            "format": None,
            "name": name,
            "checks": [{"id": "file", "status": "fail", "detail": "the file exceeds the verification size limit"}],
            "images": [],
            "summary": {},
        }
    try:
        fmt = detect_format(name)
    except Exception as exc:  # noqa: BLE001
        if (name or "").rsplit(".", 1)[-1].casefold() in ("html", "htm"):
            fmt = "html"
        else:
            return {
                "status": "fail",
                "format": None,
                "name": name,
                "checks": [{"id": "format", "status": "fail", "detail": str(exc)}],
                "images": [],
                "summary": {},
            }

    checks: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    summary: dict[str, Any] = {"bytes": len(data)}
    if fmt == "pdf":
        _pdf(data, checks, summary)
    elif fmt == "docx":
        _docx(data, checks, summary)
    elif fmt == "xlsx":
        _xlsx(data, checks, summary)
    elif fmt == "pptx":
        _pptx(data, checks, summary)
    elif fmt == "html":
        _html(data, checks, summary)
    else:  # pragma: no cover - detect_format is a closed set
        _check(checks, "format", "fail", f"unsupported format {fmt!r}")
    if fmt != "html":
        _render(data, fmt, name, ctx, checks, images, enabled=render)

    statuses = {check["status"] for check in checks}
    status = "fail" if "fail" in statuses else ("warn" if "warn" in statuses or "unavailable" in statuses else "ok")
    return {
        "status": status,
        "format": fmt,
        "name": name,
        "sha256": hashlib.sha256(data).hexdigest(),
        "checks": checks,
        "images": images,
        "summary": summary,
    }


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, DocumentError):
        return f"{exc.code}: {exc.message}", {"error": exc.code, "message": exc.message}
    return f"VERIFY_ERROR: {exc}", {"error": "VERIFY_ERROR", "message": str(exc)}


async def _verify(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    artifact_id = str(args.get("artifactId") or "").strip()
    path = str(args.get("source") or args.get("path") or "").strip()
    session_file = str(args.get("sessionFile") or "").strip()
    if not artifact_id and not path and not session_file:
        return _err(DocumentError(
            "VERIFY_SOURCE_REQUIRED",
            "provide artifactId, sessionFile, or source/path for the deliverable to verify",
        ))
    try:
        if artifact_id:
            data, name, _artifact = _read_artifact(ctx, artifact_id)
        elif session_file:
            data, name = _read_session(ctx, session_file, str(args.get("sessionKind") or "output"))
        else:
            data, name = _read_path(path)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)

    result = verify_bytes(data, name, ctx=ctx, render=bool(args.get("render", True)))
    failed = [check for check in result["checks"] if check["status"] == "fail"]
    warned = [check for check in result["checks"] if check["status"] in ("warn", "unavailable")]
    if result["status"] == "fail":
        head = f"Deliverable FAILED verification ({len(failed)} failing check(s))."
    elif result["status"] == "warn":
        head = f"Deliverable verified with {len(warned)} warning(s)."
    else:
        head = "Deliverable verified."
    lines = [head]
    for check in result["checks"]:
        lines.append(f"- [{check['status']}] {check['id']}: {check['detail']}")
    if result["images"]:
        lines.append(
            "Rendered page 1 to an image asset; look at it before delivery."
            if result["images"][0].get("assetId")
            else "Rendered page 1 (not stored as an asset)."
        )
    return "\n".join(lines), result


def register_deliverable_verify_tool(registry: ToolRegistry) -> list[str]:
    if registry.get("deliverable_verify") is not None:
        return []
    registry.register(ToolDefinition(
        name="deliverable_verify",
        description=(
            "Verify a produced deliverable BEFORE presenting it: counts pages/sheets/"
            "slides, checks the OOXML package and PDF text layer, detects formula "
            "errors and values-only workbooks (no live formulas), flags empty slides, "
            "and renders the first page/slide/sheet so you can look at it. Accepts an "
            "artifactId (preferred), a sessionFile, or a confined source path. A "
            "missing renderer is reported as unavailable, never as a pass. Use this on "
            "every report, PDF, workbook and deck you are about to hand over."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "artifactId": {"type": "string"},
                "sessionFile": {"type": "string"},
                "sessionKind": {"type": "string", "enum": ["output", "context"]},
                "source": {"type": "string"},
                "path": {"type": "string"},
                "render": {"type": "boolean", "description": "Render page 1 when a renderer is available (default true)."},
            },
        },
        handler=_verify,
        permission="read",
        risk="low",
        timeout_ms=180_000,
    ))
    return ["deliverable_verify"]


__all__ = ["verify_bytes", "register_deliverable_verify_tool"]
