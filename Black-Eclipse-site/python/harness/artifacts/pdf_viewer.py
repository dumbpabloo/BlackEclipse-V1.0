"""On-demand PDF pages for the real viewer (W12).

The browser never downloads a whole 200-page PDF to read page 1. This module
answers three bounded questions about one stored PDF:

- how many pages, and how big is each page (metadata only, no rasterization);
- one page's text as lines with normalized boxes (the selectable text layer);
- one page as a PNG at a bounded raster scale.

It is read-only and never rewrites the file. Text-layer support depends on
`pypdfium2`; without it the viewer still rasterizes and says the text layer is
unavailable rather than pretending a selection exists.
"""

from __future__ import annotations

import math
from typing import Any

MAX_PAGES = 500
MAX_TEXT_LINES = 4_000
MAX_LINE_CHARS = 2_000
MAX_RASTER_PIXELS = 40_000_000  # ~40MP per page; a scale beyond this is clamped
MAX_SCALE = 3.0


class PdfViewerError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _pdfium() -> Any:
    try:
        import pypdfium2 as pdfium  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        raise PdfViewerError(
            "PDF_RENDERER_UNAVAILABLE",
            "pypdfium2 is not installed, so PDF pages cannot be read or rendered",
        ) from exc
    return pdfium


def _open(data: bytes) -> Any:
    if not data or b"%PDF-" not in data[:1024]:
        raise PdfViewerError("PDF_INVALID", "the file is not a PDF")
    pdfium = _pdfium()
    try:
        return pdfium.PdfDocument(data)
    except Exception as exc:  # noqa: BLE001
        raise PdfViewerError("PDF_INVALID", f"the PDF could not be opened: {exc}") from exc


def page_count(data: bytes) -> int:
    doc = _open(data)
    try:
        return len(doc)
    finally:
        doc.close()


def page_sizes(data: bytes, limit: int = MAX_PAGES) -> dict[str, Any]:
    """Page count plus per-page point sizes, capped at `limit` pages."""
    doc = _open(data)
    try:
        total = len(doc)
        shown = min(total, max(1, limit))
        pages = []
        for index in range(shown):
            try:
                width, height = doc[index].get_size()
            except Exception:  # noqa: BLE001 - one bad page must not hide the rest
                width, height = 0.0, 0.0
            pages.append({"index": index, "width": round(float(width), 2), "height": round(float(height), 2)})
        return {
            "pageCount": total,
            "pages": pages,
            "truncated": total > shown,
            "renderer": "pypdfium2",
            "textLayer": True,
        }
    finally:
        doc.close()


def _line_of(chars: list[tuple[str, tuple[float, float, float, float]]]) -> tuple[str, tuple[float, float, float, float]]:
    text = "".join(char for char, _ in chars)[:MAX_LINE_CHARS]
    left = min(box[0] for _, box in chars)
    bottom = min(box[1] for _, box in chars)
    right = max(box[2] for _, box in chars)
    top = max(box[3] for _, box in chars)
    return text, (left, bottom, right, top)


def page_text(data: bytes, index: int) -> dict[str, Any]:
    """One page's text grouped into lines with normalized (0..1) boxes."""
    doc = _open(data)
    try:
        total = len(doc)
        if index < 0 or index >= total:
            raise PdfViewerError("PDF_PAGE_OUT_OF_RANGE", f"page {index + 1} is not in a {total}-page PDF")
        page = doc[index]
        width, height = page.get_size()
        try:
            textpage = page.get_textpage()
        except Exception as exc:  # noqa: BLE001
            raise PdfViewerError("PDF_TEXT_LAYER_UNAVAILABLE", f"the text layer could not be read: {exc}") from exc
        try:
            count = textpage.count_chars()
            lines: list[dict[str, Any]] = []
            current: list[tuple[str, tuple[float, float, float, float]]] = []
            line_center = None
            line_height = 0.0

            def flush() -> None:
                nonlocal current, line_center, line_height
                if current:
                    text, box = _line_of(current)
                    if text.strip():
                        lines.append({
                            "text": text.strip(),
                            "x": max(0.0, min(1.0, box[0] / width)) if width else 0.0,
                            "y": max(0.0, min(1.0, 1 - box[3] / height)) if height else 0.0,
                            "w": max(0.0, min(1.0, (box[2] - box[0]) / width)) if width else 0.0,
                            "h": max(0.0, min(1.0, (box[3] - box[1]) / height)) if height else 0.0,
                        })
                current = []
                line_center = None
                line_height = 0.0

            for char_index in range(count):
                if len(lines) >= MAX_TEXT_LINES:
                    break
                try:
                    char = textpage.get_text_range(char_index, 1)
                    box = textpage.get_charbox(char_index)
                except Exception:  # noqa: BLE001 - a missing glyph box is skipped
                    continue
                if not char:
                    continue
                if char in ("\n", "\r"):
                    flush()
                    continue
                center = (box[1] + box[3]) / 2
                char_height = max(0.1, box[3] - box[1])
                if char.isspace():
                    # A space's box sits on the baseline and its height is ~0;
                    # it must not decide whether a new line started.
                    current.append((char, box))
                    continue
                if current and line_center is not None and abs(center - line_center) > max(2.0, line_height * 0.6):
                    flush()
                current.append((char, box))
                if line_center is None:
                    line_center = center
                    line_height = char_height
                else:
                    line_height = max(line_height, char_height)
            flush()
            return {
                "page": index,
                "width": round(float(width), 2),
                "height": round(float(height), 2),
                "hasTextLayer": bool(lines),
                "lines": lines,
            }
        finally:
            try:
                textpage.close()
            except Exception:  # noqa: BLE001
                pass
    finally:
        doc.close()


def _bounded_scale(width: float, height: float, scale: float) -> float:
    clean = float(scale) if math.isfinite(float(scale)) else 1.5
    clean = min(MAX_SCALE, max(0.5, clean))
    area = max(1.0, float(width) * float(height))
    return min(clean, math.sqrt(MAX_RASTER_PIXELS / area))


def render_pdf_page(data: bytes, index: int, scale: float = 1.5) -> tuple[bytes, int, int]:
    """One page as PNG bytes plus its pixel size, with a bounded scale."""
    doc = _open(data)
    try:
        total = len(doc)
        if index < 0 or index >= total:
            raise PdfViewerError("PDF_PAGE_OUT_OF_RANGE", f"page {index + 1} is not in a {total}-page PDF")
        width, height = doc[index].get_size()
    finally:
        doc.close()
    try:
        from ..document_intelligence.render import render_page  # noqa: PLC0415

        rendered = render_page(data, kind="pdf", page_index=index, scale=_bounded_scale(width, height, scale))
    except PdfViewerError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise PdfViewerError("PDF_RENDER_UNAVAILABLE", f"the page could not be rasterized: {exc}") from exc
    return rendered.data, rendered.width, rendered.height


__all__ = [
    "MAX_PAGES",
    "PdfViewerError",
    "page_count",
    "page_sizes",
    "page_text",
    "render_pdf_page",
]
