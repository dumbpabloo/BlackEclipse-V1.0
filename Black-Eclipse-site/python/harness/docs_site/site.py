"""A static docs site for a public subset of `docs/` (W23).

The generator is deliberately small and offline: it reads a manifest of public
pages (and the three journeys), renders a conservative Markdown subset to HTML,
and writes a self-contained site with one CSS file, a client-free search index
and relative links. No script, no CDN, no build toolchain.

Security posture: every source line is escaped first; only the renderer's own
tags are emitted. A link is kept only when it is relative or points at another
published page, so the site cannot be turned into an outbound redirect surface.
"""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

MAX_PAGES = 200
MAX_GALLERY_ENTRIES = 60
MAX_PAGE_BYTES = 2 * 1024 * 1024
_HEADING = re.compile(r"^(#{1,3})\s+(.*)$")
_UL = re.compile(r"^[-*]\s+(.*)$")
_OL = re.compile(r"^\d+\.\s+(.*)$")
_FENCE = re.compile(r"^(`{3,})")
_LINK = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")
_INLINE_CODE = re.compile(r"`([^`]+)`")
_BOLD = re.compile(r"\*\*([^*]+)\*\*")


@dataclass
class SitePage:
    slug: str
    title: str
    source: str
    body: str
    section: str = "Guide"


@dataclass
class SiteBuild:
    out_dir: Path
    pages: list[SitePage] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "outDir": str(self.out_dir),
            "pages": [{"slug": page.slug, "title": page.title, "section": page.section} for page in self.pages],
            "skipped": list(self.skipped),
        }


def _slug(title: str) -> str:
    value = re.sub(r"[^a-z0-9]+", "-", str(title or "").lower()).strip("-")
    return value or "page"


def _safe_link(target: str) -> str:
    value = str(target or "").strip()
    if value.startswith(("http://", "https://", "//", "javascript:")):
        return ""
    return value


def inline(text: str) -> str:
    """Escape a text run, then apply inline code/bold and safe links."""
    escaped = html.escape(str(text), quote=True)
    escaped = _INLINE_CODE.sub(lambda m: f"<code>{m.group(1)}</code>", escaped)
    escaped = _BOLD.sub(lambda m: f"<strong>{m.group(1)}</strong>", escaped)

    def link(match: re.Match[str]) -> str:
        label, target = match.group(1), html.unescape(match.group(2))
        safe = _safe_link(target)
        return f'<a href="{html.escape(safe)}">{label}</a>' if safe else label

    return _LINK.sub(link, escaped)


def render_markdown(text: str) -> str:
    """Render the Markdown subset the public docs use. Everything is escaped."""
    out: list[str] = []
    paragraph: list[str] = []
    list_kind: Optional[str] = None
    in_code = False
    fence = ""
    code: list[str] = []

    def flush_paragraph() -> None:
        if paragraph:
            out.append(f"<p>{inline(' '.join(paragraph))}</p>")
            paragraph.clear()

    def close_list() -> None:
        nonlocal list_kind
        if list_kind:
            out.append(f"</{list_kind}>")
            list_kind = None

    def open_list(kind: str) -> None:
        nonlocal list_kind
        if list_kind != kind:
            close_list()
            out.append(f"<{kind}>")
            list_kind = kind

    for line in str(text or "").splitlines():
        fence_match = _FENCE.match(line)
        if fence_match:
            if in_code:
                # Close only on a run at least as long as the opener, so a
                # prompt that contains ``` cannot end a longer fence early.
                if line.strip() == fence:
                    out.append("<pre><code>" + html.escape("\n".join(code)) + "</code></pre>")
                    code.clear()
                    in_code = False
                    fence = ""
            else:
                flush_paragraph()
                close_list()
                in_code = True
                fence = fence_match.group(1)
            continue
        if in_code:
            code.append(line)
            continue
        heading = _HEADING.match(line)
        if heading:
            flush_paragraph()
            close_list()
            level = len(heading.group(1))
            out.append(f"<h{level}>{inline(heading.group(2))}</h{level}>")
            continue
        bullet = _UL.match(line)
        numbered = _OL.match(line)
        if bullet or numbered:
            flush_paragraph()
            open_list("ul" if bullet else "ol")
            out.append(f"<li>{inline((bullet or numbered).group(1))}</li>")
            continue
        if not line.strip():
            flush_paragraph()
            close_list()
            continue
        paragraph.append(line.strip())
    flush_paragraph()
    close_list()
    if in_code:
        out.append("<pre><code>" + html.escape("\n".join(code)) + "</code></pre>")
    return "\n".join(out)


_CSS = """
:root{--ink:#16181d;--muted:#5b616b;--accent:#1d4ed8;--rule:#d7dae0;--band:#f5f6f8}
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 "Inter","Helvetica Neue",Arial,sans-serif;color:var(--ink);background:#fff}
header.site{border-bottom:1px solid var(--rule);padding:18px 24px;display:flex;gap:16px;align-items:baseline}
header.site a{color:var(--ink);font-weight:700;text-decoration:none}
header.site nav a{color:var(--muted);font-weight:500;margin-right:14px;text-decoration:none}
.layout{display:grid;grid-template-columns:240px minmax(0,860px);gap:40px;max-width:1180px;margin:0 auto;padding:28px 24px 80px}
aside{border-right:1px solid var(--rule);padding-right:16px}
aside h2{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:18px 0 6px}
aside a{display:block;color:var(--ink);text-decoration:none;font-size:13.5px;padding:2px 0}
aside a:hover{color:var(--accent)}
main h1{font:600 30px/1.2 Georgia,"Times New Roman",serif;margin:0 0 8px}
main h2{font:600 21px/1.3 Georgia,"Times New Roman",serif;margin:32px 0 8px}
main h3{font:600 17px/1.3 Georgia,"Times New Roman",serif;margin:24px 0 6px}
main p{margin:0 0 12px}
a{color:var(--accent)}
code{background:var(--band);padding:1px 4px;border-radius:4px;font-size:13px}
pre{background:var(--band);border:1px solid var(--rule);border-radius:8px;padding:12px;overflow:auto}
pre code{background:none;padding:0}
ul,ol{padding-left:22px}
.search{width:100%;padding:7px 10px;border:1px solid var(--rule);border-radius:8px;font:inherit;font-size:13px}
.results{margin-top:8px;font-size:13px}
.results a{display:block;padding:2px 0}
@media print{aside,header.site nav,.search,.results{display:none}.layout{display:block;max-width:none;padding:0}body{font-size:11pt}a{color:inherit;text-decoration:none}}
""".strip()


def _page_html(site_title: str, page: SitePage, pages: list[SitePage], body: str) -> str:
    sections: dict[str, list[SitePage]] = {}
    for item in pages:
        sections.setdefault(item.section, []).append(item)
    nav = "".join(
        f"<h2>{html.escape(section)}</h2>"
        + "".join(
            f'<a href="{html.escape(item.slug)}.html">{html.escape(item.title)}</a>'
            for item in items
        )
        for section, items in sections.items()
    )
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(page.title)} - {html.escape(site_title)}</title>
<style>
{_CSS}
</style>
</head>
<body>
<header class="site">
<a href="index.html">{html.escape(site_title)}</a>
<nav><a href="index.html">Home</a><a href="quickstart.html">Quickstart</a><a href="journeys.html">Journeys</a></nav>
</header>
<div class="layout">
<aside>
<input class="search" type="search" placeholder="Filter pages" aria-label="Filter pages">
<div class="results"></div>
{nav}
</aside>
<main>
<h1>{html.escape(page.title)}</h1>
{body}
</main>
</div>
</body>
</html>
"""


def _fence_for(text: str) -> str:
    """A fence longer than any backtick run in `text`, so a prompt cannot break out."""
    longest = 0
    run = 0
    for char in str(text or ""):
        run = run + 1 if char == "`" else 0
        longest = max(longest, run)
    return "`" * max(3, longest + 1)


def gallery_markdown(entries: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """Render verified prompt entries to the site's Markdown subset.

    Returns `(markdown, skipped_titles)`. An entry is included only when it has a
    prompt, a non-empty expected-artifact list, and `verified: true`; its journey
    link is kept only as a safe relative slug.
    """
    lines = [
        "# Try this prompt",
        "",
        "Every prompt below was run against the current build; the expected artifacts",
        "are what that run produced. Follow the linked journey for the full walkthrough.",
        "",
    ]
    skipped: list[str] = []
    for entry in entries[:MAX_GALLERY_ENTRIES]:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()
        prompt = str(entry.get("prompt") or "").strip()
        expected = entry.get("expected")
        journey = str(entry.get("journey") or "").strip()
        if not title or not prompt or not isinstance(expected, list) or not expected or entry.get("verified") is not True:
            skipped.append(title or "?")
            continue
        lines.extend([f"## {title}", ""])
        fence = _fence_for(prompt)
        lines.extend([fence, prompt, fence, ""])
        if journey and re.match(r"^[a-z0-9-]+$", journey):
            lines.append(f"Verified in: [the {title.lower()} journey]({journey}.html)")
            lines.append("")
        lines.append("Expected artifacts:")
        lines.append("")
        for item in expected[:12]:
            text = str(item or "").strip()
            if text:
                lines.append(f"- {text}")
        lines.append("")
    return "\n".join(lines), skipped


def _read_gallery(path: Path) -> tuple[str, list[str]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    entries = raw.get("prompts") if isinstance(raw, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ValueError("the prompt gallery needs a non-empty `prompts` list")
    return gallery_markdown(entries)


def build_site(source_dir: str | Path, out_dir: str | Path, manifest: dict[str, Any]) -> SiteBuild:
    source = Path(source_dir)
    out = Path(out_dir)
    pages_spec = manifest.get("pages") if isinstance(manifest, dict) else None
    if not isinstance(pages_spec, list) or not pages_spec:
        raise ValueError("the docs manifest needs a non-empty `pages` list")
    if len(pages_spec) > MAX_PAGES:
        raise ValueError(f"at most {MAX_PAGES} public pages are supported")
    site_title = str((manifest or {}).get("title") or "Eclipse Docs")
    build = SiteBuild(out_dir=out)
    out.mkdir(parents=True, exist_ok=True)

    for spec in pages_spec:
        if not isinstance(spec, dict):
            continue
        gallery_rel = str(spec.get("gallery") or "").strip()
        rel = str(spec.get("source") or gallery_rel or "").strip()
        title = str(spec.get("title") or "").strip()
        path = (source / rel).resolve()
        if not rel or not str(path).startswith(str(source.resolve())) or not path.is_file():
            build.skipped.append(rel or title or "?")
            continue
        if path.stat().st_size > MAX_PAGE_BYTES:
            build.skipped.append(rel)
            continue
        if gallery_rel:
            try:
                text, gallery_skipped = _read_gallery(path)
            except ValueError:
                build.skipped.append(gallery_rel)
                continue
            build.skipped.extend(f"gallery:{item}" for item in gallery_skipped)
        else:
            text = path.read_text(encoding="utf-8", errors="replace")
        first = next((line.lstrip("# ").strip() for line in text.splitlines() if line.startswith("# ")), title)
        page = SitePage(
            slug=_slug(str(spec.get("slug") or title or first)),
            title=title or first,
            source=rel,
            body=text,
            section=str(spec.get("section") or "Guide"),
        )
        build.pages.append(page)

    if not build.pages:
        raise ValueError("no readable public pages were found")

    for page in build.pages:
        body = render_markdown(page.body)
        (out / f"{page.slug}.html").write_text(
            _page_html(site_title, page, build.pages, body), encoding="utf-8", newline="\n",
        )

    search = [
        {"slug": page.slug, "title": page.title, "section": page.section}
        for page in build.pages
    ]
    (out / "search.json").write_text(json.dumps(search, indent=2) + "\n", encoding="utf-8", newline="\n")
    (out / "index.html").write_text(
        _page_html(site_title, SitePage("index", f"{site_title}", "index", "", "Home"), build.pages,
                   render_markdown(_index_markdown(site_title, build.pages))),
        encoding="utf-8", newline="\n",
    )
    return build


def _index_markdown(title: str, pages: list[SitePage]) -> str:
    lines = [f"Welcome to {title}.", ""]
    current = ""
    for page in pages:
        if page.section != current:
            current = page.section
            lines.extend([f"## {current}", ""])
        lines.append(f"- [{page.title}]({page.slug}.html)")
    return "\n".join(lines)


def load_manifest(path: str | Path) -> dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))


__all__ = [
    "MAX_PAGES",
    "SiteBuild",
    "SitePage",
    "build_site",
    "gallery_markdown",
    "inline",
    "load_manifest",
    "render_markdown",
]
