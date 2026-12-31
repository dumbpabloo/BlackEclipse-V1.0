"""Bounded, read-only inline preview parser for spreadsheets, datasets & Office docs.

Supports:
  * Tabular: `.xlsx`, `.xlsm` (openpyxl, read_only + data_only, never runs macros),
    `.csv`, `.tsv` (stdlib csv), `.parquet` (duckdb).
  * Documents: `.docx` (python-docx), `.pptx` (python-pptx).
  * Legacy `.xls`: returns an honest unsupported envelope rather than crashing.

All outputs are bounded (row/column/block caps) so large workbooks or datasets
never exhaust memory or flood the desktop renderer.
"""

from __future__ import annotations

import csv
import datetime as _dt
import io
import os
import tempfile
from pathlib import Path
from typing import Any, Optional

MAX_PREVIEW_FILE_BYTES = 25 * 1024 * 1024  # 25 MB cap for inline parsing
MAX_COLS = 100
MAX_LIMIT = 500
DEFAULT_LIMIT = 200
MAX_SCAN_ROWS = 20_000
MAX_DOC_BLOCKS = 300
MAX_SLIDES = 100

SPREADSHEET_EXTS = frozenset({".xlsx", ".xlsm", ".xls", ".csv", ".tsv", ".parquet"})
OFFICE_DOC_EXTS = frozenset({".docx", ".pptx"})


def _ext_of(name: str) -> str:
    return Path(name or "").suffix.lower()


def _cell_value(val: Any) -> Any:
    if val is None:
        return ""
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val
    if isinstance(val, (_dt.datetime, _dt.date, _dt.time)):
        return val.isoformat()
    text = str(val)
    return text if len(text) <= 2000 else text[:2000] + "…"


def _clamp_window(offset: int, limit: int) -> tuple[int, int]:
    safe_offset = max(0, int(offset or 0))
    safe_limit = max(1, min(int(limit or DEFAULT_LIMIT), MAX_LIMIT))
    return safe_offset, safe_limit


def _preview_xlsx(
    data: bytes, *, sheet: Optional[str], offset: int, limit: int,
) -> dict[str, Any]:
    try:
        import openpyxl  # noqa: PLC0415
    except ImportError:
        return {
            "kind": "unsupported",
            "format": "xlsx",
            "reason": "openpyxl is not installed in this runtime.",
        }
    try:
        wb = openpyxl.load_workbook(
            io.BytesIO(data), read_only=True, data_only=True,
        )
    except Exception as exc:  # noqa: BLE001
        return {
            "kind": "error",
            "format": "xlsx",
            "reason": f"Could not open Excel workbook: {exc}",
        }
    try:
        names = list(wb.sheetnames)
        if not names:
            return {
                "kind": "spreadsheet",
                "format": "xlsx",
                "sheets": [],
                "activeSheet": "",
                "columns": [],
                "rows": [],
                "offset": 0,
                "limit": limit,
                "totalRows": 0,
                "truncated": False,
            }
        sheets_meta: list[dict[str, Any]] = []
        for sname in names:
            ws_meta = wb[sname]
            sheets_meta.append({
                "name": sname,
                "rowCount": int(ws_meta.max_row or 0),
                "colCount": min(int(ws_meta.max_column or 0), MAX_COLS),
            })
        active = sheet if (sheet and sheet in names) else names[0]
        ws = wb[active]

        columns: list[str] = []
        rows: list[list[Any]] = []
        data_row_idx = 0
        total_data_rows = 0
        capped_scan = False
        header_found = False

        for raw_row in ws.iter_rows(values_only=True, max_col=MAX_COLS):
            vals = [_cell_value(c) for c in raw_row]
            # Trim trailing empty cells per row
            while vals and vals[-1] == "":
                vals.pop()
            if not header_found:
                if not vals:
                    continue
                columns = [str(v) if v != "" else f"Col {i + 1}" for i, v in enumerate(vals)]
                header_found = True
                continue
            if total_data_rows >= MAX_SCAN_ROWS:
                capped_scan = True
                break
            if offset <= data_row_idx < offset + limit:
                if len(vals) > len(columns):
                    for extra_i in range(len(columns), min(len(vals), MAX_COLS)):
                        columns.append(f"Col {extra_i + 1}")
                padded = vals[:len(columns)] + [""] * max(0, len(columns) - len(vals))
                rows.append(padded)
            data_row_idx += 1
            total_data_rows += 1

        return {
            "kind": "spreadsheet",
            "format": "xlsx",
            "sheets": sheets_meta,
            "activeSheet": active,
            "columns": columns,
            "rows": rows,
            "offset": offset,
            "limit": limit,
            "totalRows": total_data_rows,
            "truncated": capped_scan or (offset + len(rows) < total_data_rows),
        }
    finally:
        wb.close()


def _preview_delimited(
    data: bytes, *, fmt: str, offset: int, limit: int,
) -> dict[str, Any]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("latin-1", errors="replace")
    delimiter = "\t" if fmt == "tsv" else ","
    if fmt == "csv":
        sample = text[:4096]
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
            delimiter = dialect.delimiter
        except csv.Error:
            delimiter = ","
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    columns: list[str] = []
    rows: list[list[Any]] = []
    total_data_rows = 0
    capped_scan = False
    header_found = False

    for raw_row in reader:
        if not header_found:
            if not any(cell.strip() for cell in raw_row):
                continue
            trimmed = raw_row[:MAX_COLS]
            columns = [c.strip() or f"Col {i + 1}" for i, c in enumerate(trimmed)]
            header_found = True
            continue
        if total_data_rows >= MAX_SCAN_ROWS:
            capped_scan = True
            break
        if offset <= total_data_rows < offset + limit:
            trimmed = raw_row[:MAX_COLS]
            if len(trimmed) > len(columns):
                for extra_i in range(len(columns), len(trimmed)):
                    columns.append(f"Col {extra_i + 1}")
            padded = [
                _cell_value(c) for c in trimmed[:len(columns)]
            ] + [""] * max(0, len(columns) - len(trimmed))
            rows.append(padded)
        total_data_rows += 1

    return {
        "kind": "spreadsheet",
        "format": fmt,
        "sheets": [{"name": "Data", "rowCount": total_data_rows, "colCount": len(columns)}],
        "activeSheet": "Data",
        "columns": columns,
        "rows": rows,
        "offset": offset,
        "limit": limit,
        "totalRows": total_data_rows,
        "truncated": capped_scan or (offset + len(rows) < total_data_rows),
    }


def _preview_parquet(data: bytes, *, offset: int, limit: int) -> dict[str, Any]:
    try:
        import duckdb  # noqa: PLC0415
    except ImportError:
        return {
            "kind": "unsupported",
            "format": "parquet",
            "reason": "duckdb is not installed in this runtime.",
        }
    tmp_path = ""
    con = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".parquet", delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name
        con = duckdb.connect(":memory:")
        total_rows = int(con.execute("SELECT COUNT(*) FROM read_parquet(?)", [tmp_path]).fetchone()[0])
        rel = con.execute(
            "SELECT * FROM read_parquet(?) LIMIT ? OFFSET ?",
            [tmp_path, limit, offset],
        )
        columns = [str(desc[0]) for desc in (rel.description or [])][:MAX_COLS]
        raw_rows = rel.fetchall()
        rows = [[_cell_value(c) for c in r[:len(columns)]] for r in raw_rows]
        return {
            "kind": "spreadsheet",
            "format": "parquet",
            "sheets": [{"name": "Parquet", "rowCount": total_rows, "colCount": len(columns)}],
            "activeSheet": "Parquet",
            "columns": columns,
            "rows": rows,
            "offset": offset,
            "limit": limit,
            "totalRows": total_rows,
            "truncated": offset + len(rows) < total_rows,
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "kind": "error",
            "format": "parquet",
            "reason": f"Could not read Parquet file: {exc}",
        }
    finally:
        if con is not None:
            con.close()
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _preview_docx(data: bytes) -> dict[str, Any]:
    try:
        import docx  # noqa: PLC0415
    except ImportError:
        return {"kind": "unsupported", "format": "docx", "reason": "python-docx is not installed."}
    try:
        doc = docx.Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        return {"kind": "error", "format": "docx", "reason": f"Could not open Word document: {exc}"}

    blocks: list[dict[str, Any]] = []
    truncated = False
    for para in doc.paragraphs:
        text = para.text.strip()
        if not text:
            continue
        if len(blocks) >= MAX_DOC_BLOCKS:
            truncated = True
            break
        style_name = str(getattr(para.style, "name", "") or "")
        level = 0
        if style_name.lower().startswith("heading"):
            parts = style_name.split()
            if parts and parts[-1].isdigit():
                level = int(parts[-1])
            else:
                level = 1
        blocks.append({"type": "heading" if level else "paragraph", "level": level, "text": text})
    for table in doc.tables:
        if len(blocks) >= MAX_DOC_BLOCKS:
            truncated = True
            break
        t_rows = [
            [_cell_value(cell.text.strip()) for cell in row.cells[:MAX_COLS]]
            for row in table.rows[:100]
        ]
        if t_rows:
            blocks.append({"type": "table", "rows": t_rows})
    return {
        "kind": "office_doc",
        "format": "docx",
        "blocks": blocks,
        "truncated": truncated,
    }


def _preview_pptx(data: bytes) -> dict[str, Any]:
    try:
        from pptx import Presentation  # noqa: PLC0415
    except ImportError:
        return {"kind": "unsupported", "format": "pptx", "reason": "python-pptx is not installed."}
    try:
        prs = Presentation(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        return {"kind": "error", "format": "pptx", "reason": f"Could not open PowerPoint deck: {exc}"}

    slides: list[dict[str, Any]] = []
    all_slides = list(prs.slides)
    truncated = len(all_slides) > MAX_SLIDES
    for idx, slide in enumerate(all_slides[:MAX_SLIDES], start=1):
        title = ""
        texts: list[str] = []
        tables: list[list[list[Any]]] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                content = "\n".join(
                    p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip()
                ).strip()
                if not content:
                    continue
                if not title and shape == getattr(slide.shapes, "title", None):
                    title = content
                else:
                    texts.append(content)
            if shape.has_table:
                t_rows = [
                    [_cell_value(cell.text.strip()) for cell in row.cells[:MAX_COLS]]
                    for row in shape.table.rows[:50]
                ]
                if t_rows:
                    tables.append(t_rows)
        slides.append({
            "number": idx,
            "title": title or f"Slide {idx}",
            "texts": texts,
            "tables": tables,
        })
    return {
        "kind": "office_slides",
        "format": "pptx",
        "slideCount": len(all_slides),
        "slides": slides,
        "truncated": truncated,
    }


def preview_file_bytes(
    name: str,
    data: bytes,
    *,
    sheet: Optional[str] = None,
    offset: int = 0,
    limit: int = DEFAULT_LIMIT,
) -> dict[str, Any]:
    """Parse supported spreadsheet/dataset/Office bytes into a bounded preview payload."""
    if len(data) > MAX_PREVIEW_FILE_BYTES:
        return {
            "kind": "unsupported",
            "format": _ext_of(name).lstrip(".") or "binary",
            "reason": (
                f"File is too large for inline preview ({len(data) / (1024 * 1024):.1f} MB; "
                f"limit {MAX_PREVIEW_FILE_BYTES // (1024 * 1024)} MB). Download it to open externally."
            ),
        }
    ext = _ext_of(name)
    safe_offset, safe_limit = _clamp_window(offset, limit)
    if ext in (".xlsx", ".xlsm"):
        return _preview_xlsx(data, sheet=sheet, offset=safe_offset, limit=safe_limit)
    if ext == ".xls":
        return {
            "kind": "unsupported",
            "format": "xls",
            "reason": (
                "Legacy Excel (.xls) binary format cannot be previewed inline. "
                "Save as .xlsx or download the file to open it in Excel."
            ),
        }
    if ext == ".csv":
        return _preview_delimited(data, fmt="csv", offset=safe_offset, limit=safe_limit)
    if ext == ".tsv":
        return _preview_delimited(data, fmt="tsv", offset=safe_offset, limit=safe_limit)
    if ext == ".parquet":
        return _preview_parquet(data, offset=safe_offset, limit=safe_limit)
    if ext == ".docx":
        return _preview_docx(data)
    if ext == ".pptx":
        return _preview_pptx(data)
    return {
        "kind": "unsupported",
        "format": ext.lstrip(".") or "binary",
        "reason": "This file type cannot be previewed inline.",
    }


__all__ = [
    "DEFAULT_LIMIT",
    "MAX_PREVIEW_FILE_BYTES",
    "OFFICE_DOC_EXTS",
    "SPREADSHEET_EXTS",
    "preview_file_bytes",
]
