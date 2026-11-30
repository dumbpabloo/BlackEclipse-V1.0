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
    width, height = 720.0, 260.0
    pad_l, pad_r, pad_t, pad_b = 52.0, 16.0, 18.0, 44.0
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
        f'<line class="axis" x1="{pad_l:.0f}" y1="{y_at(0):.1f}" x2="{width - pad_r:.0f}" y2="{y_at(0):.1f}" />',
        f'<line class="axis" x1="{pad_l:.0f}" y1="{pad_t:.0f}" x2="{pad_l:.0f}" y2="{height - pad_b:.0f}" />',
    ]
    if kind == "line":
        points = " ".join(f"{x_at(i):.1f},{y_at(v):.1f}" for i, v in enumerate(values))
        parts.append(f'<polyline class="line" points="{points}" />')
        for i, value in enumerate(values):
            parts.append(f'<circle class="dot" cx="{x_at(i):.1f}" cy="{y_at(value):.1f}" r="3" />')
    else:
        slot = plot_w / max(len(values), 1)
        bar_w = max(4.0, slot * 0.6)
        for i, value in enumerate(values):
            top = y_at(max(value, 0.0))
            bottom = y_at(min(value, 0.0))
            parts.append(
                f'<rect class="bar" x="{pad_l + slot * i + (slot - bar_w) / 2:.1f}" '
                f'y="{top:.1f}" width="{bar_w:.1f}" height="{max(1.0, bottom - top):.1f}" />'
            )
    for i, value in enumerate(values):
        parts.append(
            f'<text class="tick" x="{x_at(i):.1f}" y="{height - pad_b + 18:.0f}" '
            f'text-anchor="middle">{_text(labels[i])}</text>'
        )
    parts.append(
        f'<text class="tick" x="{pad_l - 8:.0f}" y="{pad_t + 4:.0f}" text-anchor="end">{_text(_fmt(high))}</text>'
    )
    parts.append(f'<text class="tick" x="{pad_l - 8:.0f}" y="{height - pad_b:.0f}" text-anchor="end">{_text(_fmt(low))}</text>')
    parts.append("</svg>")
    values_text = ", ".join(f"{labels[i]}: {_fmt(values[i])}{(' ' + unit) if unit else ''}" for i in range(len(values)))
    caption = _text(block.get("caption") or values_text)
    return f'<figure class="chart">{"".join(parts)}<figcaption>{caption}</figcaption></figure>'


def _table(block: dict[str, Any]) -> str:
    headers = [str(header) for header in (block.get("headers") or [])]
    rows = list(block.get("rows") or [])
    if not headers and rows:
        headers = [str(cell) for cell in (rows[0] if isinstance(rows[0], list) else [])]
        rows = rows[1:]
    head = "".join(f"<th>{_text(header)}</th>" for header in headers)
    body = []
    for row in rows:
        cells = row if isinstance(row, (list, tuple)) else [row]
        body.append("<tr>" + "".join(f"<td>{_text(cell)}</td>" for cell in cells) + "</tr>")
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


def _blocks(blocks: Sequence[dict[str, Any]], allow_cdn: bool) -> str:
    out: list[str] = []
    for block in list(blocks or [])[:MAX_BLOCKS]:
        if not isinstance(block, dict):
            continue
        kind = str(block.get("type") or "paragraph").casefold()
        if kind == "heading":
            level = max(1, min(3, int(block.get("level") or 1) + 1))
            out.append(f"<h{level}>{_text(block.get('text'))}</h{level}>")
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
    return "\n".join(out)


_CSS = """
:root{--ink:#16181d;--muted:#5b616b;--accent:#1d4ed8;--rule:#d7dae0;--paper:#ffffff;--band:#f4f6f8;--good:#166534;--bad:#991b1b}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 "Inter","Helvetica Neue",Arial,sans-serif}
main{max-width:860px;margin:0 auto;padding:56px 40px 72px}
header.report{border-bottom:2px solid var(--ink);padding-bottom:16px;margin-bottom:28px}
h1{font:600 28px/1.2 Georgia,"Times New Roman",serif;margin:0 0 6px}
h2{font:600 19px/1.3 Georgia,"Times New Roman",serif;margin:34px 0 10px}
h3{font:600 16px/1.3 Georgia,"Times New Roman",serif;margin:24px 0 8px}
p{margin:0 0 12px}
.subtitle{color:var(--muted);margin:0}
.asof{color:var(--muted);font-size:12px;margin-top:8px}
ul,ol{margin:0 0 14px;padding-left:22px}
li{margin:0 0 5px}
blockquote{margin:0 0 16px;padding:10px 14px;border-left:3px solid var(--accent);background:var(--band);color:var(--muted)}
.muted{color:var(--muted)}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 18px}
.metric{border:1px solid var(--rule);border-radius:8px;padding:10px 12px;background:var(--band)}
.metric-label{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.metric-value{font:600 20px/1.25 Georgia,"Times New Roman",serif;margin-top:4px}
.metric-delta{font-size:12px;color:var(--muted);margin-top:2px}
.metric-delta.up{color:var(--good)}
.metric-delta.down{color:var(--bad)}
.table-wrap{overflow-x:auto;margin:0 0 18px}
table{width:100%;border-collapse:collapse;font-size:13px}
caption{caption-side:top;text-align:left;color:var(--muted);font-size:12px;padding-bottom:6px}
th,td{border-bottom:1px solid var(--rule);padding:7px 9px;text-align:left;vertical-align:top}
th{background:var(--band);font-weight:600}
td:not(:first-child),th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
.chart{margin:0 0 20px}
.chart-svg{width:100%;height:auto;display:block;background:var(--paper)}
.chart-svg .axis{stroke:var(--rule);stroke-width:1}
.chart-svg .bar{fill:var(--accent)}
.chart-svg .line{fill:none;stroke:var(--accent);stroke-width:2}
.chart-svg .dot{fill:var(--accent)}
.chart-svg .tick{fill:var(--muted);font-size:11px}
figcaption{color:var(--muted);font-size:12px;margin-top:6px}
.sources{font-size:12px;color:var(--muted)}
.sources .src-asof{font-variant-numeric:tabular-nums}
.sources .src-note{margin-left:6px}
.sources a{color:var(--accent);word-break:break-all}
.page-break{border-top:1px dashed var(--rule);margin:28px 0}
footer.report{margin-top:40px;border-top:1px solid var(--rule);padding-top:10px;color:var(--muted);font-size:11px}
@media print{
  :root{--ink:#000;--muted:#333;--rule:#999;--band:#f2f2f2;--accent:#000;--paper:#fff}
  @page{size:Letter;margin:18mm 16mm}
  body{font-size:11pt}
  main{max-width:none;padding:0}
  a{color:inherit;text-decoration:none}
  .chart-svg .bar,.chart-svg .dot{fill:#444}
  .chart-svg .line{stroke:#444}
  .page-break{page-break-after:always;border:0;margin:0}
  h2,h3,figure,table{break-inside:avoid}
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

    body = _blocks(blocks, allow_cdn)
    if not body.strip():
        body = '<p class="muted">This report has no content blocks.</p>'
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
