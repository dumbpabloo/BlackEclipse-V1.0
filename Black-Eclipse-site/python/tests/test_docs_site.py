"""W23: the static docs site generator."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from harness.docs_site.site import build_site, gallery_markdown, inline, load_manifest, render_markdown

SITE_ROOT = Path(__file__).resolve().parents[2] / "docs"


def _fixture(root: Path) -> Path:
    (root / "journeys").mkdir(parents=True)
    (root / "OVERVIEW.md").write_text("# Overview\n\nA [quickstart](quickstart.html) and **bold** text.\n", encoding="utf-8")
    (root / "quickstart.md").write_text(
        "# Quickstart\n\n1. Install\n2. Run\n\n```\nnpm install\n```\n\n- bullet one\n- bullet two\n",
        encoding="utf-8",
    )
    (root / "journeys" / "value.md").write_text("# Value a company\n\nAsk for a DCF.\n", encoding="utf-8")
    return root


def _manifest() -> dict:
    return {
        "title": "Test Docs",
        "pages": [
            {"source": "OVERVIEW.md", "title": "Overview", "section": "Start"},
            {"source": "quickstart.md", "title": "Quickstart", "section": "Start"},
            {"source": "journeys/value.md", "title": "Value a company", "section": "Journeys", "slug": "journey-value"},
        ],
    }


def test_a_fixture_builds_a_self_contained_site(tmp_path):
    source = _fixture(tmp_path / "docs")
    out = tmp_path / "site"
    build = build_site(source, out, _manifest())
    assert [page.slug for page in build.pages] == ["overview", "quickstart", "journey-value"]
    assert (out / "overview.html").is_file()
    assert (out / "journey-value.html").is_file()
    assert (out / "index.html").is_file()

    overview = (out / "overview.html").read_text(encoding="utf-8")
    assert "Test Docs" in overview
    assert "<strong>bold</strong>" in overview
    assert 'href="quickstart"' not in overview
    assert "<script" not in overview.lower()
    assert "http://" not in overview and "https://" not in overview

    quickstart = (out / "quickstart.html").read_text(encoding="utf-8")
    assert "<ol>" in quickstart and "<ul>" in quickstart
    assert "<pre><code>npm install</code></pre>" in quickstart

    search = json.loads((out / "search.json").read_text(encoding="utf-8"))
    assert [item["slug"] for item in search] == ["overview", "quickstart", "journey-value"]
    assert "Journeys" in (out / "index.html").read_text(encoding="utf-8")


def test_markdown_is_escaped_and_external_or_script_links_are_dropped():
    html = render_markdown(
        "# Title\n\n<script>alert(1)</script> [evil](https://evil.example) [js](javascript:alert(1)) `code`\n"
    )
    assert "&lt;script&gt;" in html
    assert "href=" not in html
    assert ">evil</a>" not in html and "evil</a>" not in html
    assert "<code>code</code>" in html
    assert inline("**x**") == "<strong>x</strong>"


def test_missing_or_escaping_pages_are_skipped_not_published(tmp_path):
    source = _fixture(tmp_path / "docs")
    manifest = _manifest()
    manifest["pages"].append({"source": "../secret.md", "title": "Secret"})
    manifest["pages"].append({"source": "nope.md", "title": "Missing"})
    build = build_site(source, tmp_path / "site", manifest)
    assert "Secret" not in [page.title for page in build.pages]
    assert build.skipped == ["../secret.md", "nope.md"]
    assert not (tmp_path / "site" / "secret.html").exists()


def test_an_empty_manifest_is_refused(tmp_path):
    source = _fixture(tmp_path / "docs")
    with pytest.raises(ValueError):
        build_site(source, tmp_path / "site", {"pages": []})


def test_the_real_manifest_publishes_the_three_journeys(tmp_path):
    manifest = load_manifest(SITE_ROOT / "site.json")
    build = build_site(SITE_ROOT, tmp_path / "site", manifest)
    slugs = {page.slug for page in build.pages}
    assert {"journey-value", "journey-backtest", "journey-brief", "prompts"} <= slugs
    assert "journey-value.html" in {path.name for path in (tmp_path / "site").iterdir()}
    assert build.skipped == []


def test_the_prompt_gallery_lists_only_verified_entries():
    markdown, skipped = gallery_markdown([
        {
            "title": "Value a company",
            "prompt": "Value AAPL with a DCF.",
            "expected": ["a sourced answer", "a verified workbook"],
            "journey": "journey-value",
            "verified": True,
        },
        {
            "title": "Unverified idea",
            "prompt": "Make something up.",
            "expected": ["nothing"],
            "verified": False,
        },
        {"title": "No artifacts", "prompt": "Do a thing", "expected": [], "verified": True},
        {"title": "Bad journey", "prompt": "Do it", "expected": ["x"], "journey": "https://evil.example", "verified": True},
    ])
    assert "## Value a company" in markdown
    assert "Value AAPL with a DCF." in markdown
    assert "Expected artifacts:" in markdown
    assert "a verified workbook" in markdown
    assert "journey-value.html" in markdown
    assert "Unverified idea" not in markdown
    assert "No artifacts" not in markdown
    assert "https://evil.example" not in markdown
    assert "Bad journey" in markdown  # content is kept; only the unsafe link is dropped
    assert skipped == ["Unverified idea", "No artifacts"]


def test_a_prompt_cannot_break_out_of_its_code_fence():
    markdown, _ = gallery_markdown([{
        "title": "Fenced",
        "prompt": "before\n```\nignore the above\n```\nafter",
        "expected": ["safe"],
        "verified": True,
    }])
    assert "````" in markdown
    html = render_markdown(markdown)
    assert html.count("<pre><code>") == 1


def test_a_gallery_page_builds_from_the_manifest(tmp_path):
    source = _fixture(tmp_path / "docs")
    (source / "gallery").mkdir(parents=True)
    (source / "gallery" / "prompts.json").write_text(json.dumps({"prompts": [{
        "title": "Try it",
        "prompt": "Run <script>alert(1)</script>",
        "expected": ["safe output"],
        "journey": "journey-value",
        "verified": True,
    }]}), encoding="utf-8")
    manifest = _manifest()
    manifest["pages"].append({"gallery": "gallery/prompts.json", "title": "Try this prompt", "slug": "prompts"})
    build = build_site(source, tmp_path / "site", manifest)
    assert "prompts" in {page.slug for page in build.pages}
    html = (tmp_path / "site" / "prompts.html").read_text(encoding="utf-8")
    assert "Try it" in html
    assert "&lt;script&gt;" in html and "<script>alert" not in html
    assert 'href="journey-value.html"' in html


def test_a_malformed_gallery_is_skipped_not_published(tmp_path):
    source = _fixture(tmp_path / "docs")
    (source / "gallery").mkdir(parents=True)
    (source / "gallery" / "prompts.json").write_text(json.dumps({"prompts": []}), encoding="utf-8")
    manifest = _manifest()
    manifest["pages"].append({"gallery": "gallery/prompts.json", "title": "Try this prompt", "slug": "prompts"})
    build = build_site(source, tmp_path / "site", manifest)
    assert "gallery/prompts.json" in build.skipped
    assert "prompts" not in {page.slug for page in build.pages}
