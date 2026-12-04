---
title: Reports (PDF, Word, Excel and computed deliverables)
status: Current
last-verified: 2026-12-04
---

# Reports

**Who this is for:** anyone changing how Eclipse turns a computed result into a
downloadable report, or debugging a report that failed to render.

## What it does

`eclipse_report` assembles a report from neutral content blocks, saves the real
file in the Artifact Center, and writes a readable copy into a folder the person
can open â€” `Documents/Eclipse` by default â€” returning its **absolute path**.
It is the reporting surface for a computed result: the agent writes the values it
actually computed, labels them computed, and never substitutes a retrieved figure
for a derived one.

Supported formats:

| Format | Writer |
|---|---|
| `pdf` | `documents/reporting.py::build_report_async` â€” the designed HTML printed by `documents/pdf_print.py` (Playwright Chromium, with a Chromium/Chrome/Edge CLI fallback). `build_pdf` (Matplotlib) remains the deterministic fallback when no browser exists. |
| `docx` | `documents/authoring.py::build_docx` (`python-docx`). |
| `xlsx` | `documents/authoring.py::build_xlsx` (`openpyxl`). |
| `pptx` | `documents/authoring.py::build_pptx` (`python-pptx`). |
| `html` | `documents/html_report.py::build_html_report` â€” one self-contained file: inline CSS, print stylesheet, escaped text, inert JSON, no scripts and no external assets. |
| `markdown` / `md` / `txt` | `documents/authoring.py` text builders. |

## Flow

```
analysis_run (compute; returns outputs + provenance)
  -> eclipse_report(format="pdf", title=..., blocks=[...], saveTo="documents")
  -> Artifact Center record (real bytes, preview/download)
  -> readable copy at C:\Users\<you>\Documents\Eclipse\<name>.pdf
  -> result carries {"path": "<absolute path>", "artifact": {...}}
```

`saveTo` accepts `documents` (default), `downloads`, `desktop`, or an absolute
folder path; a relative path is refused, because it would depend on a working
directory the person never chose. `document_create` follows the same rule.

The copy is written by `documents/outputs.py::publish` (atomic temp file +
`os.replace`, a name collision becomes `name (2).ext`, no separator or `..` can
survive in a file name). If that copy fails the tool still succeeds â€” the
Artifact Center bytes are durable â€” and the result says plainly which folder it
could not write.

For a reusable report, build a `report_template` capability through the
Capability Builder; the recipe computes the values, then `eclipse_report`
renders them.

## Block vocabulary

- `heading` (`text`, `level` 1â€“3)
- `paragraph` (`text`)
- `bullets` / `numbers` (`items`)
- `table` (`headers`, `rows`, optional `caption`)
- `chart` (`kind` `bar`/`line`, `labels`, `values`, optional `title`, `unit`, `caption`) â€” inline SVG, no chart library
- `metrics` (`items`: `{label, value, delta?, tone?}`)
- `sources` (`items`: `{label, url?, asOf?, note?}`)
- `quote` (`text`)
- `page_break`

PDF pages are paginated automatically; tables are bounded and long cell text is
truncated. The Matplotlib fallback also draws `chart`, `metrics`, `sources` and
`quote` blocks, so no block is silently dropped. Word/Excel/PowerPoint use the
existing authoring builders, so their content rules are unchanged.

## PDF reports

A PDF is a print of the same designed HTML report, not a second layout engine:

```
build_report_async("pdf", ...)
  -> html_report.build_html_report(...)      one self-contained document
  -> pdf_print.html_to_pdf_async(...)        Chromium print, offline
  -> Artifact Center + readable copy
```

`pdf_print.py` uses Playwright Chromium when the package is importable, then a
direct `chrome`/`chromium`/`msedge` `--print-to-pdf` invocation when it is not.
Both paths render escaped, script-free HTML with network requests blocked; the
browser's footer carries the footer text and `page / total`. If neither engine is
present, the report is still produced by `build_pdf` (plain but real) and the
renderer status is reported honestly. `renderer_description()` names the engine
that actually ran.

Consequences: charts print as vector SVG, numeric table columns are right
aligned with tabular figures, and `metrics`/`sources` appear in the PDF. The
`@media print` stylesheet supplies the printed palette and page-break rules; the
browser's page margins and footer replace CSS `@page` margin boxes, which
Chromium does not implement.

## HTML reports

`eclipse_report(format="html", ...)` produces one file that opens offline and
prints through the browser's print path. The template is fixed â€” there is no
arbitrary HTML authoring:

- **Escaping:** every title, text, table cell, label and source is
  `html.escape`d, so `<script>` in a heading or a cell is text.
- **No executable content:** no `<script>`, no `on*=` handlers, no `<iframe>`,
  no `<object>`/`<embed>`. Structured data goes into
  `<template id="eclipse-data" type="application/json">` with `<`, `>`, `&`
  escaped as JSON unicode escapes.
- **CSP:** a `Content-Security-Policy` meta denies scripts, frames, forms and
  all connections; style is inline-only.
- **External assets:** none by default. `allowCdn` may keep an `https` link only
  for the allowlisted host (`cdn.jsdelivr.net`), and the link stays text unless
  the host matches; `http`/`javascript:`/other hosts are dropped with
  "(link omitted)" so provenance stays readable.
- **Print:** `@media print` sets Letter margins, forces ink/rule colours,
  darkens chart fills for grayscale, avoids breaking a table/figure, and turns
  `page_break` into a real page break.
- **Embedded data:** `data` is capped at 10MB; over that the tool returns
  `REPORT_EMBEDDED_DATA_TOO_LARGE` instead of writing a file. `asOf` renders the
  as-of line under the title.
- **Preview:** the Artifact Center renders `text/html` in a `sandbox=""` iframe,
  and the inline download route sends a `sandbox; default-src 'none'` CSP header
  as defence in depth.
- **Verification:** `deliverable_verify` checks the doctype, charset, CSP, print
  stylesheet, absence of executable scripts, absence of disallowed external
  references, and that the embedded JSON parses. HTML is reviewed in the
  browser/iframe, not rasterized, so `render` is a pass with that explanation.

## Finding a file again (`file_locate`)

The chat filesystem tools are confined to the bound project, so "where is the
PDF you just made?" had no honest route once the file lived in Documents or
Downloads. `file_locate` searches the person's own folders â€” the Eclipse export
folder, Downloads, Documents, Desktop â€” plus the bound workspace, and answers
with **absolute paths, newest first**:

- inputs: `query` (name fragment or glob), `extensions`, `sinceDays`, `limit`,
  optional `folders`;
- bounds: depth 4, 60 000 scanned entries, a skip list (`node_modules`, `.git`,
  `AppData`, `Library`, â€¦), hidden folders skipped;
- a miss names the folders it searched â€” it never guesses a path.

`documents/outputs.py` holds both halves: `publish()` (write + absolute path) and
`locate()` (bounded search). `outputs.destination()` resolves `documents`/
`downloads`/`desktop` through the shell's *known folders* on Windows
(`SHGetKnownFolderPath`), so a OneDrive-redirected Documents folder still works.

Code-tool writes (`write_file`, `create_file`, `code_edit`, patches) also return
`absolutePath` and append `Absolute path: â€¦` to the tool text (Hermes does the
same), so "where did that land?" is answerable for project files too.

## Artifact and honesty rules

- Bytes are registered through the ONE `ArtifactService.register_bytes` with
  `source_tool="eclipse_report"`; the file appears in the Artifact Center.
- A missing writer library, an unrenderable format, or an unavailable artifact
  store returns a coded error (`DOCUMENT_LIBRARY_MISSING`,
  `REPORT_RENDER_UNAVAILABLE`, `REPORT_RENDER_FAILED`, `ARTIFACT_UNAVAILABLE`) â€” never a fake file.
- A computed value in a report is labelled computed; the tool cannot verify the
  provenance of a number it is given, so the agent must supply the computed
  result and its method.
- No network, no arbitrary filesystem path (the export folder or an explicit
  absolute folder the user named), no macro execution.

## Tests

`python/tests/test_reports.py` covers real PDF bytes, docx/xlsx dispatch,
artifact registration, empty-report refusal and unsupported-format refusal.
`python/tests/test_html_report.py` (W11) covers the self-contained template
(doctype/CSP/print CSS/inline SVG), XSS escaping, the 10MB embedded-data refusal,
the CDN link opt-in, and `deliverable_verify` accepting a generated report while
failing a scripted/external one. `python/tests/test_file_outputs.py` covers the
export copy, the absolute path in the result, collision-safe names, `saveTo`, and
`file_locate` (including an honest miss).
`python/tests/test_documents_authoring.py` covers the existing builders.

`scripts/verify_file_outputs.py` is the machine-checkable end-to-end proof: run
it with the vendored interpreter to print this machine's export/search folders,
create a real PDF through the `eclipse_report` handler, print the absolute path
the agent receives, and find the same file again with `file_locate` by name:

```bash
scripts/vendor/python/python.exe scripts/verify_file_outputs.py
```

It exits non-zero unless the path is absolute, the bytes are a real `%PDF-`, and
the locate result is the same file.

## Not yet implemented

- Embedded report figures (the analysis figure is already an Artifact Center
  image; a future block can place it directly on a PDF page).
- PDF styling templates and PDF/A.
- A report-template UI (the capability appears in Capability Studio - Generated).
