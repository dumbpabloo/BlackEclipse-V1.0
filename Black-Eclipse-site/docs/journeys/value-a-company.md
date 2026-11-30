# Journey: value a company

**Goal:** go from a ticker to a sourced valuation memo and a live DCF workbook.

1. Ask for the evidence first:

   > Value AAPL with a 10-year DCF. Pull the latest filing figures, show the source and as-of date for every input, and mark unavailable data as UNAVAILABLE.

2. Confirm the model shape before the file. The agent should show revenue,
   margin, capex, working capital, WACC and terminal growth with each input's
   provenance. If a figure is missing, the answer says so instead of inventing it.

3. Build and verify the workbook:

   > Build the model as a live workbook with formulas and a WACC x terminal-growth
   > sensitivity grid, then verify it.

   Expected: `workbook_create` registers an artifact, `workbook_verify` passes
   required formulas, the error scan, recalculation and the sensitivity-centre
   assertion. A typed value where a formula belongs fails verification.

4. Ask for the memo:

   > Write a one-page PDF memo with the valuation range, the assumptions and the
   > sources. Verify it before you give it to me.

   Expected: `eclipse_report` (PDF) plus `deliverable_verify`; the result names
   the absolute path and the artifact id.

**What "done" looks like:** a sourced answer, a verified `.xlsx` whose derived
cells are formulas, and a verified PDF. Screenshots for this journey come from a
live run (`docs/journeys/README.md` explains how to capture them); none are
committed without that run.
