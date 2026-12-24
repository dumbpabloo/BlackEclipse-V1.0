---
title: Documentation Home
status: Current
last-verified: 2026-12-24
---

# BlackEclipse Documentation

Start here. This folder is the **canonical, human-readable explanation of how
BlackEclipse works**. It is written for someone who just cloned the repo and
wants to understand the system — not for the compiler.

> **Code is the source of truth for *what* happens. These docs are the source of
> truth for *why*, *how it fits together*, and *where to look*.** When they
> disagree, the code wins — then fix the doc.

## Read in this order

| # | Doc | Answers |
|---|-----|---------|
| 1 | [OVERVIEW.md](./OVERVIEW.md) | What is this product, and what is the mental model? |
| 2 | [QUICKSTART.md](./QUICKSTART.md) | How do I run it and see something working? |
| 3 | [ARCHITECTURE.md](./ARCHITECTURE.md) | What are the layers and the big moving parts? |
| 4 | [DATA-FLOW.md](./DATA-FLOW.md) | Where does data come from, and how does it reach the screen? |
| 5 | [NAVIGATION.md](./NAVIGATION.md) | Which file do I open to change X? |
| 6 | [DECISIONS.md](./DECISIONS.md) | Why is it built this way? (ADRs) |
| 7 | [GLOSSARY.md](./GLOSSARY.md) | What does this word mean here? |
| 8 | [CHANGELOG.md](./CHANGELOG.md) | What changed recently (material changes)? |
| 9 | [OPEN-SOURCE-READINESS.md](./OPEN-SOURCE-READINESS.md) | Is the repository safe to make public? (readiness, not an intro) |
| 10 | [public-readme.md](./public-readme.md) | What does the public README claim, and what evidence backs each claim? |

Related: root [`AGENTS.md`](../../AGENTS.md) (always-on coding-agent rules),
[`../README.md`](../README.md) (project intro),
[`../CONTRIBUTING.md`](../CONTRIBUTING.md) (dev setup), the review skill at
[`../skills/black-eclipse-review/SKILL.md`](../skills/black-eclipse-review/SKILL.md),
and specialist references in `../skills/` (design system + workspace patterns).

### Task-specific

| Doc | Answers |
|---|---|
| [CLI.md](./CLI.md) | How do I run one agent turn or fetch an artifact from a script/CI? |
| [deliverable-design.md](./deliverable-design.md) | How should a generated report, PDF, deck or workbook look? |

---

## Documentation rules

- **Change-based obligations and changelog policy live in the root
  [`AGENTS.md`](../../AGENTS.md).** This file does not duplicate that table.
- Document what the code cannot tell you — intent, "why", invariants, and how to
  navigate. Do not re-document source code.
- **Stale is not deleted — stale is marked.** Set `status: Stale` and leave the
  content with a note on what changed.
- Bump `last-verified` only when you actually re-read the doc against the code.
- **`NAVIGATION.md` is the update trigger table.** Update it when adding or
  moving a top-level folder or major module.
- **`DECISIONS.md` is the authoritative ADR log** (`ADR-NNN`); harness/runtime
  `ADR-HNN` decisions live in [`harness/decisions.md`](./harness/decisions.md).
- Material changes are recorded in `CHANGELOG.md`; older entries rotate into
  `docs/changelog/YYYY-MM.md`.

### Front-matter contract

Every doc starts with exactly these keys:

```yaml
---
title: <human title>
status: Draft | Current | Stale
last-verified: YYYY-MM-DD
---
```

- `status: Draft` — written from intent, not yet confirmed against the code.
- `status: Current` — re-read against the code on `last-verified`.
- `status: Stale` — known to be behind reality; the body says where.

## Public docs site (W23)

A small public subset is published as a static, offline site:

```bash
python scripts/build-docs-site.py
# -> .black-eclipse/docs-site/index.html (open it directly)
```

- `docs/site.json` is the public manifest (title, section, source, optional slug).
  Only listed pages are published; a missing or path-escaping source is skipped,
  never silently published.
- `python/harness/docs_site/site.py` renders a conservative Markdown subset
  (headings, paragraphs, lists, fenced code, inline code/bold, relative links).
  Every line is escaped first; external, protocol-relative and `javascript:` links
  are dropped, and the site has no scripts, no CDN and no network calls.
- The output is self-contained: HTML pages, one inline stylesheet and
  `search.json`; the navigation is generated from the manifest sections.
- Three journeys live under `docs/journeys/` (value a company, backtest an idea,
  morning brief) with the exact prompts and expected verified artifacts.
- `docs/gallery/prompts.json` is the **prompt gallery**: verified example prompts
  with their expected artifacts and a journey link. It is rendered by the same
  generator (`"gallery": "gallery/prompts.json"` in `docs/site.json`); only
  entries with `verified: true` and at least one expected artifact are published,
  and a prompt that contains code fences cannot break out of its block.
  Screenshots are captured from a live run and are never mocked; a journey without
  captures still publishes its text.

Tests: `python/tests/test_docs_site.py` (fixture build, escaping/dropped links,
path-escape skips, empty-manifest refusal, the real manifest, gallery
filtering/fence safety).
