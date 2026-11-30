"""W12: on-demand PDF pages for the real viewer (metadata, text layer, raster)."""

from __future__ import annotations

import base64
import io
import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-pdf-viewer-"), "agent-memory.db"),
)
os.environ.setdefault(
    "HARNESS_ARTIFACT_ROOT",
    os.path.join(tempfile.mkdtemp(prefix="be-pdf-viewer-files-"), "artifacts"),
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from harness.artifacts.pdf_viewer import (  # noqa: E402
    MAX_PAGES,
    PdfViewerError,
    page_count,
    page_sizes,
    page_text,
    render_pdf_page,
)
from harness.main import app  # noqa: E402

client = TestClient(app)


def _pdf_bytes(pages: int = 3) -> bytes:
    from matplotlib.backends.backend_pdf import PdfPages
    from matplotlib.figure import Figure

    buffer = io.BytesIO()
    with PdfPages(buffer) as pdf:
        for index in range(pages):
            figure = Figure(figsize=(6, 4))
            figure.text(0.1, 0.8, f"Page {index + 1} heading")
            figure.text(0.1, 0.6, f"Revenue grew {index + 1}2% on a constant-currency basis.")
            pdf.savefig(figure)
    return buffer.getvalue()


@pytest.fixture(scope="module")
def pdf() -> bytes:
    return _pdf_bytes(3)


def test_metadata_counts_pages_and_sizes(pdf):
    data = page_sizes(pdf)
    assert data["pageCount"] == 3
    assert [page["index"] for page in data["pages"]] == [0, 1, 2]
    first = data["pages"][0]
    assert first["width"] > 0 and first["height"] > 0
    assert data["renderer"] == "pypdfium2"
    assert data["textLayer"] is True
    assert page_count(pdf) == 3


def test_page_text_has_readable_lines_with_normalized_boxes(pdf):
    page = page_text(pdf, 1)
    assert page["page"] == 1
    assert page["hasTextLayer"] is True
    text = " ".join(line["text"] for line in page["lines"])
    assert "Page 2 heading" in text
    assert "Revenue grew 22%" in text
    for line in page["lines"]:
        assert 0.0 <= line["x"] <= 1.0
        assert 0.0 <= line["y"] <= 1.0
        assert 0.0 < line["w"] <= 1.0
        assert 0.0 < line["h"] <= 1.0
    ys = [line["y"] for line in page["lines"]]
    assert ys == sorted(ys), "lines are ordered top to bottom"


def test_page_text_out_of_range_is_a_named_error(pdf):
    with pytest.raises(PdfViewerError) as caught:
        page_text(pdf, 3)
    assert caught.value.code == "PDF_PAGE_OUT_OF_RANGE"


def test_a_corrupt_pdf_is_a_named_error_not_a_blank_page():
    with pytest.raises(PdfViewerError) as caught:
        page_sizes(b"%PDF-1.4\nthis is not a real pdf")
    assert caught.value.code == "PDF_INVALID"
    with pytest.raises(PdfViewerError) as caught:
        page_sizes(b"not a pdf at all")
    assert caught.value.code == "PDF_INVALID"


def test_render_returns_a_png_for_one_page(pdf):
    png, width, height = render_pdf_page(pdf, 2, scale=1.0)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert width > 0 and height > 0
    # A wild scale is clamped, not trusted.
    png2, width2, _ = render_pdf_page(pdf, 0, scale=99)
    assert png2[:4] == b"\x89PNG"
    assert width2 >= width


def test_the_page_cap_is_documented():
    assert MAX_PAGES >= 200


def _register(name: str, data: bytes) -> str:
    response = client.post("/artifacts", json={
        "name": name,
        "contentBase64": base64.b64encode(data).decode(),
    })
    assert response.status_code == 200, response.text
    return response.json()["artifact"]["id"]


def test_api_metadata_page_image_and_text(pdf):
    artifact_id = _register("viewer-proof.pdf", pdf)

    meta = client.get(f"/artifacts/{artifact_id}/pdf")
    assert meta.status_code == 200, meta.text
    assert meta.json()["pageCount"] == 3
    assert meta.json()["pages"][0]["index"] == 0

    image = client.get(f"/artifacts/{artifact_id}/pdf/pages/1", params={"scale": 1.0})
    assert image.status_code == 200, image.text
    assert image.headers["content-type"] == "image/png"
    assert image.content[:8] == b"\x89PNG\r\n\x1a\n"

    text = client.get(f"/artifacts/{artifact_id}/pdf/pages/1/text")
    assert text.status_code == 200, text.text
    body = text.json()
    assert body["page"] == 1
    assert any("Page 2" in line["text"] for line in body["lines"])


def test_api_out_of_range_and_non_pdf_are_named(pdf):
    artifact_id = _register("viewer-range.pdf", pdf)
    missing = client.get(f"/artifacts/{artifact_id}/pdf/pages/9")
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "PDF_PAGE_OUT_OF_RANGE"

    csv_id = _register("not-a-pdf.csv", b"a,b\n1,2\n")
    not_pdf = client.get(f"/artifacts/{csv_id}/pdf")
    assert not_pdf.status_code == 415
    assert not_pdf.json()["detail"]["code"] == "PDF_NOT_A_PDF"


def test_api_corrupt_pdf_is_an_explicit_error():
    artifact_id = _register("broken.pdf", b"%PDF-1.4\nnot really")
    response = client.get(f"/artifacts/{artifact_id}/pdf")
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "PDF_INVALID"
