"""Self-contained HTML reports (W11).

One fixed template, no arbitrary HTML authoring: every text value is escaped,
every table/chart is built from typed blocks, CSS is inline, and the document
carries no JavaScript and no external asset by default. The result opens offline
in a fresh browser and prints to a clean PDF through the browser's print path.

Security posture:

- all text is escaped (`html.escape`), so a `<script>` in a paragraph is text;
- only `https` links on the allowlisted CDN host may appear, and only when the
  caller explicitly opts in (`allowCdn`) - a report never fetches anything;
- a Content-Security-Policy meta denies scripts, frames, forms and connections;
- embedded data is inert JSON in a `<template>` and is size-capped, so a report
  cannot smuggle a 10MB payload into chat or the Artifact Center.
"""

from __future__ import annotations

import html
import json
import math
import re
from typing import Any, Optional, Sequence

MAX_EMBEDDED_BYTES = 10 * 1024 * 1024
MAX_BLOCKS = 2_000
MAX_CHART_POINTS = 60
CDN_HOSTS = ("cdn.jsdelivr.net",)
HTML_MIME = "text/html"

_CSP = (
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


class HtmlReportError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _text(value: Any) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def _json_for_template(payload: Any) -> str:
    """JSON that cannot terminate the `<template>` element or open a tag."""
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    return (
        text.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _url(value: Any, allow_cdn: bool) -> str:
    """Return an href only for an allowlisted https host, else ''.

    A source URL from a model or a document is untrusted input; the report keeps
    the label and drops the link unless the operator opted into the CDN and the
    host matches exactly.
    """
    if not allow_cdn:
        return ""
    raw = str(value or "").strip()
    if not raw.startswith("https://"):
        return ""
    rest = raw[len("https://"):]
    host = rest.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0].lower()
    if host.split(":", 1)[0] not in CDN_HOSTS:
        return ""
    return _text(raw)


def _fmt(value: float) -> str:
    if not math.isfinite(value):
        return "n/a"
    if abs(value) >= 1000:
        return f"{value:,.0f}"
    if abs(value) >= 10:
        return f"{value:,.1f}".rstrip("0").rstrip(".")
    return f"{value:,.3f}".rstrip("0").rstrip(".")


def _is_number(value: Any) -> bool:
    """A cell that should be right-aligned and use tabular numerals."""
    text = str(value or "").strip().replace(",", "")
    if not text:
        return False
    if text.endswith("%"):
        text = text[:-1]
    elif text.endswith(("x", "×")):
        text = text[:-1]
    try:
        float(text)
    except ValueError:
        return False
    return True


def _slug(text: Any, index: int) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", str(text or "").casefold()).strip("-")[:42]
    return f"{base or 'section'}-{index}"


def _toc(items: Sequence[tuple[str, int, str]]) -> str:
    """A short table of contents for a long, website-like report."""
    if len(items) < 3:
        return ""
    entries = []
    for anchor, level, text in items[:40]:
        entries.append(
            f'<li class="toc-l{max(1, min(3, level))}">'
            f'<a href="#{anchor}">{_text(text)}</a></li>'
        )
    return (
        '<nav class="toc" aria-label="Contents">'
        '<div class="toc-title">Contents</div>'
        f'<ol>{"".join(entries)}</ol></nav>'
    )


def _chart_svg(block: dict[str, Any]) -> str:
    labels = [str(label) for label in (block.get("labels") or [])][:MAX_CHART_POINTS]
    raw_values = list(block.get("values") or [])[:MAX_CHART_POINTS]
    kind = str(block.get("kind") or "bar").casefold()
    values: list[float] = []
    for value in raw_values:
        try:
            number = float(value)
        except (TypeError, ValueError):
            number = 0.0
        values.append(number if math.isfinite(number) else 0.0)
    if not values:
        return '<p class="muted">No chart data was supplied.</p>'
    if len(labels) < len(values):
        labels += [str(index + 1) for index in range(len(labels), len(values))]
    title = _text(block.get("title") or "")
    unit = _text(block.get("unit") or "")
    width, height = 860.0, 300.0
    pad_l, pad_r, pad_t, pad_b = 68.0, 20.0, 24.0, 48.0
    plot_w, plot_h = width - pad_l - pad_r, height - pad_t - pad_b
    low = min([0.0] + values)
    high = max([0.0] + values)
    span = (high - low) or 1.0

    def x_at(index: int) -> float:
        if len(values) == 1:
            return pad_l + plot_w / 2
        return pad_l + plot_w * index / (len(values) - 1)

    def y_at(value: float) -> float:
        return pad_t + plot_h * (1 - (value - low) / span)

    parts = [
        f'<svg class="chart-svg" viewBox="0 0 {width:.0f} {height:.0f}" role="img" '
        f'aria-label="{title or "chart"}">',
    ]
    # Horizontal gridlines with a readable value on each one: a chart without a
    # scale is decoration, not evidence.
    for step in range(5):
        value = low + span * step / 4
        y = y_at(value)
        parts.append(
            f'<line class="grid" x1="{pad_l:.0f}" y1="{y:.1f}" '
            f'x2="{width - pad_r:.0f}" y2="{y:.1f}" />'
        )
        parts.append(
            f'<text class="tick" x="{pad_l - 10:.0f}" y="{y + 3.5:.1f}" '
            f'text-anchor="end">{_text(_fmt(value))}</text>'
        )
    parts.append(
        f'<line class="axis" x1="{pad_l:.0f}" y1="{y_at(0):.1f}" '
        f'x2="{width - pad_r:.0f}" y2="{y_at(0):.1f}" />'
    )
    parts.append(
        f'<line class="axis" x1="{pad_l:.0f}" y1="{pad_t:.0f}" '
        f'x2="{pad_l:.0f}" y2="{height - pad_b:.0f}" />'
    )
    if kind == "line":
        area = (
            f"M {x_at(0):.1f} {y_at(0):.1f} "
            + " ".join(f"L {x_at(i):.1f} {y_at(v):.1f}" for i, v in enumerate(values))
            + f" L {x_at(len(values) - 1):.1f} {y_at(0):.1f} Z"
        )
        parts.append(f'<path class="area" d="{area}" />')
        points = " ".join(f"{x_at(i):.1f},{y_at(v):.1f}" for i, v in enumerate(values))
        parts.append(f'<polyline class="line" points="{points}" />')
        for i, value in enumerate(values):
            parts.append(f'<circle class="dot" cx="{x_at(i):.1f}" cy="{y_at(value):.1f}" r="3.4" />')
    else:
        slot = plot_w / max(len(values), 1)
        bar_w = max(4.0, slot * 0.58)
        for i, value in enumerate(values):
            top = y_at(max(value, 0.0))
            bottom = y_at(min(value, 0.0))
            parts.append(
                f'<rect class="bar" x="{pad_l + slot * i + (slot - bar_w) / 2:.1f}" '
                f'y="{top:.1f}" width="{bar_w:.1f}" height="{max(1.0, bottom - top):.1f}" rx="2" />'
            )
            if len(values) <= 8:
                parts.append(
                    f'<text class="value" x="{pad_l + slot * i + slot / 2:.1f}" '
                    f'y="{top - 6:.1f}" text-anchor="middle">{_text(_fmt(value))}</text>'
                )
    step = 1 if len(values) <= 14 else max(1, len(values) // 10)
    for i, value in enumerate(values):
        if i % step:
            continue
        parts.append(
            f'<text class="tick" x="{x_at(i):.1f}" y="{height - pad_b + 20:.0f}" '
            f'text-anchor="middle">{_text(labels[i])}</text>'
        )
    if unit:
        parts.append(
            f'<text class="unit" x="{pad_l:.0f}" y="{pad_t - 10:.0f}" '
            f'text-anchor="start">{unit}</text>'
        )
    parts.append("</svg>")
    values_text = ", ".join(f"{labels[i]}: {_fmt(values[i])}{(' ' + unit) if unit else ''}" for i in range(len(values)))
    caption = _text(block.get("caption") or values_text)
    heading = f'<div class="chart-title">{title}</div>' if title else ""
    return (
        f'<figure class="chart">{heading}{"".join(parts)}'
        f'<figcaption>{caption}</figcaption></figure>'
    )


def _table(block: dict[str, Any]) -> str:
    headers = [str(header) for header in (block.get("headers") or [])]
    rows = list(block.get("rows") or [])
    if not headers and rows:
        headers = [str(cell) for cell in (rows[0] if isinstance(rows[0], list) else [])]
        rows = rows[1:]
    # Align a column to the right when the column is numeric. Numbers are the
    # thing a reader compares; ragged numbers are a design defect.
    numeric: list[bool] = []
    for index in range(max(len(headers), 1)):
        values = [
            (row[index] if isinstance(row, (list, tuple)) and index < len(row) else row)
            for row in rows
        ]
        numeric.append(bool(values) and all(_is_number(value) for value in values))
    head = "".join(
        f'<th scope="col" class="{"num" if numeric[i] else ""}">{_text(header)}</th>'
        for i, header in enumerate(headers)
    )
    body = []
    for row in rows:
        cells = row if isinstance(row, (list, tuple)) else [row]
        body.append(
            "<tr>"
            + "".join(
                f'<td class="{"num" if i < len(numeric) and numeric[i] else ""}">{_text(cell)}</td>'
                for i, cell in enumerate(cells)
            )
            + "</tr>"
        )
    caption = block.get("caption")
    return (
        '<div class="table-wrap"><table>'
        + (f"<caption>{_text(caption)}</caption>" if caption else "")
        + (f"<thead><tr>{head}</tr></thead>" if head else "")
        + f"<tbody>{''.join(body)}</tbody></table></div>"
    )


def _metrics(block: dict[str, Any]) -> str:
    cards = []
    for item in list(block.get("items") or [])[:24]:
        if not isinstance(item, dict):
            continue
        tone = str(item.get("tone") or "").casefold()
        tone_class = " up" if tone == "up" else (" down" if tone == "down" else "")
        cards.append(
            '<div class="metric">'
            f'<div class="metric-label">{_text(item.get("label"))}</div>'
            f'<div class="metric-value">{_text(item.get("value"))}</div>'
            + (
                f'<div class="metric-delta{tone_class}">{_text(item.get("delta"))}</div>'
                if item.get("delta") is not None
                else ""
            )
            + "</div>"
        )
    return f'<div class="metrics">{"".join(cards)}</div>' if cards else ""


def _sources(block: dict[str, Any], allow_cdn: bool) -> str:
    items = []
    for item in list(block.get("items") or [])[:200]:
        if isinstance(item, str):
            item = {"label": item}
        if not isinstance(item, dict):
            continue
        label = _text(item.get("label") or item.get("name") or "Source")
        as_of = _text(item.get("asOf") or item.get("as_of") or "")
        note = _text(item.get("note") or "")
        href = _url(item.get("url"), allow_cdn)
        raw_url = str(item.get("url") or "").strip()
        if href:
            link = f' <a href="{href}" rel="noreferrer noopener">{_text(raw_url)}</a>'
        elif raw_url:
            link = f' <span class="src-url">{_text(raw_url)} (link omitted)</span>'
        else:
            link = ""
        suffix = "".join(
            part for part in (
                f' <span class="src-asof">{as_of}</span>' if as_of else "",
                f' <span class="src-note">{note}</span>' if note else "",
            )
        )
        items.append(f"<li>{label}{link}{suffix}</li>")
    return f'<ol class="sources">{"".join(items)}</ol>' if items else ""


def _blocks(
    blocks: Sequence[dict[str, Any]], allow_cdn: bool,
) -> tuple[str, list[tuple[str, int, str]]]:
    out: list[str] = []
    toc: list[tuple[str, int, str]] = []
    for index, block in enumerate(list(blocks or [])[:MAX_BLOCKS]):
        if not isinstance(block, dict):
            continue
        kind = str(block.get("type") or "paragraph").casefold()
        if kind == "heading":
            level = max(1, min(3, int(block.get("level") or 1) + 1))
            raw = str(block.get("text") or "")
            anchor = _slug(raw, index)
            toc.append((anchor, level, raw))
            out.append(f'<h{level} id="{anchor}">{_text(raw)}</h{level}>')
        elif kind == "bullets":
            items = "".join(f"<li>{_text(item)}</li>" for item in (block.get("items") or []))
            out.append(f"<ul>{items}</ul>")
        elif kind == "numbers":
            items = "".join(f"<li>{_text(item)}</li>" for item in (block.get("items") or []))
            out.append(f"<ol>{items}</ol>")
        elif kind == "table":
            out.append(_table(block))
        elif kind == "chart":
            out.append(_chart_svg(block))
        elif kind == "metrics":
            out.append(_metrics(block))
        elif kind == "sources":
            out.append(_sources(block, allow_cdn))
        elif kind == "page_break":
            out.append('<div class="page-break"></div>')
        elif kind == "quote":
            out.append(f'<blockquote>{_text(block.get("text"))}</blockquote>')
        else:
            out.append(f"<p>{_text(block.get('text'))}</p>")
    return "\n".join(out), toc


_CSS = """
:root{
  --ink:#1a1c22;--muted:#5b616b;--accent:#1d4ed8;--accent-soft:#eef2ff;
  --rule:#d7dae0;--paper:#ffffff;--band:#f6f7f9;--band-2:#fafbfc;
  --good:#166534;--bad:#991b1b;
  --serif:Georgia,"Times New Roman",serif;
  --sans:"Segoe UI","Inter","Helvetica Neue",Arial,sans-serif;
  --mono:"JetBrains Mono","Cascadia Mono",Consolas,monospace;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
main{max-width:880px;margin:0 auto;padding:64px 44px 80px}
header.report{position:relative;padding:24px 0 22px 26px;border-top:3px solid var(--ink);border-bottom:1px solid var(--rule);margin-bottom:34px}
header.report::before{content:"";position:absolute;left:0;top:24px;bottom:22px;width:5px;border-radius:3px;background:var(--accent)}
.eyebrow{font:600 11px/1 var(--sans);letter-spacing:.16em;text-transform:uppercase;color:var(--accent);margin:0 0 12px}
h1{font:600 34px/1.16 var(--serif);letter-spacing:-.01em;margin:0 0 8px}
h2{font:600 21px/1.3 var(--serif);letter-spacing:-.005em;margin:40px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--rule)}
h3{font:600 16.5px/1.35 var(--serif);margin:26px 0 8px}
p{margin:0 0 13px}
.subtitle{color:var(--muted);font-size:16px;margin:0}
.asof{color:var(--muted);font:12px/1.4 var(--mono);font-variant-numeric:tabular-nums;margin:12px 0 0;letter-spacing:.01em}
ul,ol{margin:0 0 16px;padding-left:22px}
li{margin:0 0 6px}
li::marker{color:var(--muted)}
blockquote{margin:0 0 18px;padding:14px 18px;border-left:3px solid var(--accent);background:var(--accent-soft);border-radius:0 8px 8px 0;color:var(--ink)}
blockquote p:last-child{margin:0}
.muted{color:var(--muted)}
.toc{margin:0 0 36px;padding:18px 22px;background:var(--band);border:1px solid var(--rule);border-radius:10px}
.toc-title{font:600 11px/1 var(--sans);letter-spacing:.14em;text-transform:uppercase;color:var(--muted);margin-bottom:12px}
.toc ol{margin:0;padding-left:18px;columns:2;column-gap:40px;font-size:13.5px}
.toc li{margin:0 0 7px;break-inside:avoid}
.toc a{color:var(--ink);text-decoration:none;border-bottom:1px solid transparent}
.toc a:hover{color:var(--accent);border-bottom-color:var(--accent)}
.toc-l2{padding-left:4px}
.toc-l3{padding-left:18px;color:var(--muted);font-size:12.5px}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:0 0 24px}
.metric{position:relative;overflow:hidden;border:1px solid var(--rule);border-radius:10px;padding:14px 16px 13px;background:var(--band)}
.metric::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--accent)}
.metric-label{font:600 11px/1.2 var(--sans);letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
.metric-value{font:600 26px/1.1 var(--serif);letter-spacing:-.01em;margin:6px 0 2px;font-variant-numeric:tabular-nums}
.metric-delta{font:600 12px/1.4 var(--sans)}
.metric-delta.up{color:var(--good)}
.metric-delta.down{color:var(--bad)}
.table-wrap{overflow-x:auto;margin:0 0 24px;border:1px solid var(--rule);border-radius:10px}
table{width:100%;border-collapse:collapse;font-size:13.5px}
caption{caption-side:top;text-align:left;color:var(--muted);font:500 12px/1.4 var(--sans);padding:10px 14px;background:var(--band-2);border-bottom:1px solid var(--rule)}
th,td{padding:9px 14px;text-align:left;vertical-align:top;border-bottom:1px solid var(--rule)}
tbody tr:last-child td{border-bottom:0}
tbody tr:nth-child(even){background:var(--band-2)}
th{background:var(--band);font:600 11.5px/1.3 var(--sans);letter-spacing:.03em;text-transform:uppercase;color:var(--muted)}
td.num,th.num{text-align:right;font-family:var(--sans);font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1,"lnum" 1}
.chart{margin:0 0 24px}
.chart-title{font:600 14.5px/1.35 var(--serif);color:var(--ink);margin:0 0 8px}
.chart-svg{width:100%;height:auto;display:block;background:var(--paper);border:1px solid var(--rule);border-radius:10px;padding:12px 6px}
.chart-svg .grid{stroke:#e8eaee;stroke-width:1}
.chart-svg .axis{stroke:#b9bec7;stroke-width:1}
.chart-svg .bar{fill:var(--accent)}
.chart-svg .area{fill:var(--accent);fill-opacity:.10;stroke:none}
.chart-svg .line{fill:none;stroke:var(--accent);stroke-width:2.4;stroke-linejoin:round;stroke-linecap:round}
.chart-svg .dot{fill:var(--paper);stroke:var(--accent);stroke-width:2}
.chart-svg .tick{fill:var(--muted);font:11px var(--sans)}
.chart-svg .value{fill:var(--ink);font:600 11px var(--sans)}
.chart-svg .unit{fill:var(--muted);font:600 10px var(--sans);letter-spacing:.08em;text-transform:uppercase}
figcaption{color:var(--muted);font-size:12px;margin-top:8px}
.sources{font:12.5px/1.5 var(--sans);color:var(--muted);padding-left:20px}
.sources li{margin:0 0 6px}
.sources .src-asof{font-family:var(--mono);font-variant-numeric:tabular-nums}
.sources .src-note{margin-left:6px}
.sources a{color:var(--accent);word-break:break-all}
.page-break{border-top:1px dashed var(--rule);margin:32px 0}
footer.report{margin-top:44px;border-top:1px solid var(--rule);padding-top:12px;color:var(--muted);font:11.5px/1.5 var(--sans)}
@media print{
  :root{--ink:#000;--muted:#333;--rule:#a9adb4;--band:#f3f4f6;--band-2:#fafafa;--accent:#000;--accent-soft:#f4f4f4;--paper:#fff}
  @page{size:Letter}
  body{font-size:10.5pt}
  main{max-width:none;padding:0}
  header.report{padding-left:0;border-top:2px solid #000}
  header.report::before{display:none}
  a{color:inherit;text-decoration:none}
  h2,h3,figure,table,.metric,.toc,blockquote{break-inside:avoid}
  .chart-svg .bar{fill:#333}
  .chart-svg .line{stroke:#333}
  .chart-svg .dot{fill:#fff;stroke:#333}
  .chart-svg .area{fill:#333;fill-opacity:.08}
  .page-break{page-break-after:always;border:0;margin:0}
  .no-print{display:none}
}
""".strip()


def build_html_report(
    *,
    title: str,
    subtitle: str = "",
    blocks: Optional[Sequence[dict[str, Any]]] = None,
    data: Any = None,
    as_of: str = "",
    footer: str = "Generated by Eclipse",
    allow_cdn: bool = False,
) -> bytes:
    """Render one self-contained, script-free HTML report."""
    clean_title = str(title or "").strip()
    if not clean_title:
        raise HtmlReportError("REPORT_TITLE_REQUIRED", "a report title is required")
    blocks = list(blocks or [])
    if len(blocks) > MAX_BLOCKS:
        raise HtmlReportError("REPORT_TOO_LARGE", f"at most {MAX_BLOCKS} blocks are supported")

    embedded = ""
    if data is not None:
        try:
            embedded = _json_for_template(data)
        except (TypeError, ValueError) as exc:
            raise HtmlReportError("REPORT_DATA_INVALID", f"embedded data is not serialisable: {exc}") from exc
        size = len(embedded.encode("utf-8"))
        if size > MAX_EMBEDDED_BYTES:
            raise HtmlReportError(
                "REPORT_EMBEDDED_DATA_TOO_LARGE",
                f"embedded data is {size} bytes; the limit is {MAX_EMBEDDED_BYTES}",
            )

    body, toc = _blocks(blocks, allow_cdn)
    if not body.strip():
        body = '<p class="muted">This report has no content blocks.</p>'
    toc_html = _toc(toc)
    as_of_line = f'<p class="asof">As of {_text(as_of)}</p>' if as_of else ""
    data_template = (
        f'<template id="eclipse-data" type="application/json">{embedded}</template>'
        if embedded
        else ""
    )
    document = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="{_CSP}">
<meta name="generator" content="Eclipse">
<title>{_text(clean_title)}</title>
<style>
{_CSS}
</style>
</head>
<body>
<main>
<header class="report">
<h1>{_text(clean_title)}</h1>
{f'<p class="subtitle">{_text(subtitle)}</p>' if subtitle else ''}
{as_of_line}
</header>
{toc_html}
{body}
<footer class="report">{_text(footer)}</footer>
</main>
{data_template}
</body>
</html>
"""
    return document.encode("utf-8")


__all__ = [
    "CDN_HOSTS",
    "HTML_MIME",
    "HtmlReportError",
    "MAX_EMBEDDED_BYTES",
    "build_html_report",
]
