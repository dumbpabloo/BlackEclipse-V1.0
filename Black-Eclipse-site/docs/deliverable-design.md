---
title: Deliverable Design Standard
status: Current
last-verified: 2026-12-04
---

# Deliverable Design Standard

**Who this is for:** anyone producing a report, PDF, deck, workbook or HTML
deliverable with Eclipse - and anyone changing the generators or the skills.

**Why this exists.** The app has a strong visual language (the frosted-glass UI)
and the deck/chart engines have themes. Generated reports and PDFs did not have
one written standard, so typography, margins, number alignment and print rules
were decided by each writer. This is the missing reference. It governs the
*deliverable*, not the app: a report is read on paper or in a viewer, not on the
Eclipse canvas.

The standard is a checklist, not a renderer. The writer implements it; reviewers
check it. It does not add a dependency or a second layout engine.

---

## 1. The tone

A deliverable is a **research-desk document**, not a landing page.

- Information density over whitespace theatre.
- Restraint over decoration: no gradients, glow, emoji icons or hero sections.
- Numbers are the protagonist: tables, figures and charts carry the page; prose
  supports them.
- Credibility cues: sources cited, dates stamped, units labelled, precision
  consistent, "computed" distinguished from "reported".

If a page could be mistaken for a generic AI output, it is not ready.

---

## 2. Type

| Role | Choice | Notes |
|---|---|---|
| Report title | One serif or distinctive grotesque | Georgia / Source Serif / Newsreader / Libre Franklin. Not the UI sans. |
| Section headings | Same family as the title, one weight up | A clear hierarchy; do not skip levels in the source. |
| Body | A clean readable sans (Segoe UI, Inter, IBM Plex Sans) | 10-11pt print, 16px screen. Left-aligned; never justified. |
| Figures, tables | Monospace with tabular numerals (JetBrains Mono) | `font-variant-numeric: tabular-nums`. |
| Captions, sources | Body sans, 8-9pt print, secondary colour | Every figure gets a source and an as-of line. |

Rules:

- Two families maximum. One is usually enough.
- No text below 8pt in print, 12px on screen; table text no smaller than 9pt.
- Headings are structure, not styled body text. In Word use `Heading 1`-`3`; in
  HTML use `h1`-`h3`.
- Decimal precision is consistent within a column. Units appear in the header,
  not on every cell.

---

## 3. Page and margins

- **PDF/print:** Letter or A4, 1in margins (0.75in when the table needs width).
  A footer carries the title (short), the date and the page number.
- **HTML:** a left-aligned reading column, max ~860px; the same margins in the
  print stylesheet; page-break rules for sections and tables.
- **Decks:** 16:9, 0.6in side margins, fixed title/kicker/rule/content/footer
  bands. One geometry function, applied to every content slide.
- **Workbooks:** inputs on their own sheet or block; one formula per line item,
  copied across periods; assumptions labelled with source and unit.

Do not centre body text. Do not let a heading sit alone at the foot of a page.
Do not split a table row across a page break.

---

## 4. Numbers and tables

- Right-align numeric columns; left-align labels; centre nothing by default.
- Use thousands separators and a consistent sign convention. Negative values
  are `-` or parentheses, never both in one column.
- A total sums the block above it; never a typed number.
- Every table has a header row that repeats across pages, explicit column
  widths, and a source/as-of line.
- Colour is not the only encoding: pair a colour with a sign, arrow or label.
- `UNAVAILABLE` is a state, not a blank cell or a zero.

---

## 5. Colour

| Role | Rule |
|---|---|
| Page ground | Paper white or ink black; no tinted background |
| Body ink | Near-black (`#1A1A1A`) on paper, near-white on ink |
| Secondary | A neutral grey with at least 4.5:1 contrast on the ground |
| Accent | One accent, used sparingly for emphasis or links. The app's lime (`#B4FF42`) is not a report accent. |
| Positive / negative | Green and red mean gain and loss **only**. Never use them for categories. |
| Charts | One accent plus neutral tints; at most 3-4 categorical colours; no rainbow default palette. |

WCAG AA is the floor for text. Check a grayscale print: if the meaning disappears,
the colour was carrying too much.

---

## 6. Charts

- A chart answers one question in its title: "Revenue grew 21% on flat headcount",
  not "Revenue".
- Label axes with units; label the source and as-of date below the figure.
- Prefer a line for time, a bar for comparison, a table when precision matters.
- No dual axes unless the units are named on both sides and the relationship is
  the point.
- No 3D, no shadows, no decorative gridlines. A light grid is enough.
- Every chart embedded in a report is also a real artifact (PNG/vector) so it can
  be checked and reused.

---

## 7. Print mechanics

- `@media print`: hide navigation, buttons and hover-only affordances; keep the
  title, the content, the sources and the page number.
- Page breaks: `break-inside: avoid` on tables, figures and callouts; a section
  starts on a new page only when it is a chapter-level break.
- Links print as readable text plus the URL where it matters.
- A dark theme must have a print/light counterpart; do not print white text on a
  dark background.
- Test with the browser's "Print to PDF" and with the server PDF writer.

---

## 8. The checklist (use before delivery)

1. `deliverable_verify` ran on the artifact and its result is reported.
2. The rendered first page/slide/sheet was looked at.
3. Type: two families max, hierarchy clear, no body text under 8pt.
4. Numbers: right-aligned, consistent precision, units in headers, totals sum.
5. Tables: repeating header, explicit widths, source/as-of line.
6. Colour: one accent, green/red only for P&L, AA contrast.
7. Charts: one question per title, units and source labelled.
8. Print: margins, page numbers, no clipped rows, grayscale still readable.
9. Workbooks: every derived cell is a formula, inputs are isolated and blue, and
   `workbook_verify` passed (required formulas, no error values, sensitivity
   centres equal their model values). A typed value where a formula belongs is a
   defect, not a shortcut.
10. Every factual value carries a source and a retrieval time; missing data says
    `UNAVAILABLE`.
11. No fabricated figure, no unsourced chart, no "looks verified" claim when the
    renderer was unavailable.

---

## 9. Where it is implemented

| Surface | Implementation |
|---|---|
| Decks | `python/harness/presentations/themes.py` (four presets), `layout.py`, `fit.py`; `docs/harness/presentations.md` |
| Charts | `python/harness/charts/theme.py` (light theme is real, not an inversion) |
| PDF reports | `python/harness/documents/pdf_print.py` (Chromium prints the HTML template: metrics, charts, right-aligned numbers, footer page numbers); `reporting.py::build_pdf` (Matplotlib) is the deterministic fallback |
| HTML reports | `python/harness/documents/html_report.py` (fixed template: serif/sans hierarchy, contents list, metric cards, vector charts, right-aligned numeric tables, inline print stylesheet, escaped text, no scripts) |
| Verification | `python/harness/documents/verify.py` (`deliverable_verify`) |
| Live workbooks | `python/harness/workbooks/` (`workbook_create`/`workbook_verify`; deterministic formula evaluator) |
| Artifact skills | `artifact-report`, `artifact-pdf`, `artifact-presentation` reference this standard |

This document is the authority for deliverable taste. The app's frosted-glass
skill remains the authority for the app UI; they are deliberately different
surfaces with different constraints.
