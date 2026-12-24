---
title: Artifact Center
status: Current
last-verified: 2026-12-23
---

# Artifact Center

**Who this is for:** anyone asking "where did the file Eclipse produced go, and
how do I find/preview/download it again?" â€” and anyone extending the catalog.

The Artifact Center is the **one durable catalog of everything Eclipse and the
user produce**: reports, datasets, charts, images, code, backtest outputs, uploaded
documents. It is reachable from the Agentic sidebar (**Artifacts**), from the agent
(`artifact_*` tools), and from every producer subsystem through one service.

## The three layers (and what NOT to confuse them with)

| Layer | Where | Owns |
|---|---|---|
| Catalog rows | `agent-memory.db` tables `HarnessArtifact*` | metadata, provenance, lifecycle, tags, collections |
| File bytes | `.black-eclipse/artifacts/<owner>/<YYYY>/<MM>/<sha16>-<name>` | the content-addressed originals + thumbnails |
| Surfaces | `/artifacts/*` (FastAPI) â†’ `/api/artifacts/**` (Next proxy) â†’ Artifact Center UI | list/search/preview/download |

The catalog is **NOT JDdS** (`jdds.db`, market data) and **NOT** another
subsystem's tables. It adds its own tables through `artifacts/store.py`'s
`_ensure_schema`, on the ONE shared `agent-memory.db` connection â€” the same
pattern as `tasks/store.py` and `execution/store.py`.

## Code map

```
python/harness/artifacts/
  model.py       contracts: Artifact, ArtifactVersion, ArtifactCollection,
                 ArtifactPage, categories/statuses/preview states, input models,
                 the closed SORT_COLUMNS table
  content.py     the ONE MIME/category/preview-kind derivation (magic-byte sniff
                 where bytes exist; extension is a hint, never proof)
  storage.py     LocalArtifactStorage â€” confined, content-addressed, atomic,
                 size-bounded; OWNS storage keys (the service never sees a path)
  store.py       ArtifactStore â€” the tables + parameterized list/search; sort
                 keys are looked up, never interpolated
  preview.py     bounded text/CSV/JSON/code extracts + Pillow image/PDF thumbs;
                 office files read as ZIP+XML (never executed); VIDEO posters
                 come from a registered extractor seam
                 (`set_video_poster_extractor` â€” the video layer installs one
                 over the renderer's FFmpeg tree; absent/failed â‡’ UNSUPPORTED,
                 never a fabricated poster)
  service.py     ArtifactService â€” register/version/preview/tag/collect/archive/
                 restore/delete/purge/reconcile; owner scope + idempotency
  compare.py     compare_versions / compare_revisions / to_markdown â€” a
                 deterministic diff of two stored revisions: checksum + size,
                 provenance, change note and metadata (added/removed/changed).
                 Bytes are compared by checksum, never line-diffed
  producers.py   the hook other subsystems call (analysis, task scheduler)
  tools.py       the `artifact_*` agent tools
  bootstrap.py   install_artifact_layer + the bounded reconciler singleton
python/harness/routers/artifacts.py   the /artifacts/* route group (operator-gated)
src/app/api/artifacts/[[...path]]/route.ts   the thin proxy (streams downloads)
src/lib/harness/artifacts-browser.ts         the client-safe UI client
src/components/screens/artifacts/artifacts-screen.tsx  the Artifact Center screen
src/components/artifacts/artifact-preview.tsx   shared preview body (Artifact Center + right report dock)
src/lib/artifacts/report-open.ts                report-artifact classifier + auto-open watcher
src/components/screens/canvas/report-artifact-view.tsx  right-dock report viewer
```

## Registration contract (how files get in)

A producer calls `ArtifactService.register(...)` (or `register_bytes` /
`register_path`) with a **source** â€” a path inside an authorized workspace root, or
inline bytes. The caller **may never supply a storage key**. The service:

1. resolves + confines the source (refused if outside every authorized root),
2. copies the bytes into the content-addressed store (atomic temp + rename),
3. computes the sha256, MIME (with magic-byte sniff) and category,
4. inserts the row, the v1 version row, tags/collection links, and a lifecycle
   event, **then** generates the preview. A preview failure never invalidates the
   original â€” it is recorded as `previewStatus: FAILED`/`UNSUPPORTED`. A
   `.deck.json` artifact previews as a readable outline (deck title + slide list)
   plus a first-slide thumbnail written by the presentation layer
   (`preview.py::_deck_outline`, `ArtifactService.set_preview_thumbnail`).

Idempotency: pass an `idempotencyKey`; a repeat returns the existing artifact
rather than creating a duplicate (this is how a run retry or a job replay stays
clean).

Producers wired today:

- `python/harness/analysis_tools.py` â€” every `ArtifactRef` an `analysis_run`
  produced (`register_run_artifacts`, idempotent per run+digest).
- `python/harness/tasks/scheduler.py` â€” a completed task's outcome artifacts
  (`register_reference_dicts`), mirrored beside the existing `HarnessTaskArtifact`.
- `python/harness/execution/orchestrator.py` â€” every file the Code Execution &
  Verification Layer collected from `dist/build/out/coverage/reports/â€¦`
  (`_register_produced`, absolute paths from the workspace binding).
- `python/harness/research/web_engine.py` â€” a completed web-research run, recorded
  as an evidence-REFERENCING report artifact (`register_research_report`,
  best-effort, idempotent per `(researchId, snapshotId)`). The Markdown report
  names claim verdicts, conflicts and an evidence appendix by id, and its metadata
  carries the `researchId`/`snapshotId`/evidence ids, so an artifact points back at
  the durable evidence records instead of duplicating them (ADR-H162).
- Agents directly: `artifact_register`, `artifact_add_version`, `artifact_list`,
  `artifact_get`, `artifact_tag`, `artifact_create_collection`.
- `python/harness/documents/` â€” the Document Authoring `document_create` tool builds
  Word/Excel/PowerPoint/Markdown/CSV/JSON files and registers the bytes here
  (`register_bytes`, explicit MIME so the category/preview resolve correctly). See
  `docs/harness/document-intelligence.md` â€º *Authoring*, ADR-H192.
- `python/harness/documents/edit/` â€” `document_edit` publishes a targeted edit as a
  NEW version through `add_version`. It passes `expectedChecksum` (the source's
  sha256); `ArtifactService.add_version` refuses with `ARTIFACT_CONFLICT` when the
  current artifact checksum no longer matches, so a concurrent edit cannot silently
  overwrite a newer version. Its idempotency key is
  `edit:<artifactId>:<planHash>:<sourceSha>`.

Terminal/filesystem discovery is the backstop: the bounded reconciler plus
explicit `artifact_register` cover files a command wrote, without ever scanning
arbitrary machine directories.

## Lifecycle

`ACTIVE â†’ ARCHIVED â†’ ACTIVE` (archive/restore are distinct and reversible) and
`â†’ DELETED â†’ PURGED`. Delete is soft (bytes retained, recoverable); purge removes
every version's bytes and the rows, and **refuses while another artifact shares the
content**. State never changes without a recorded `HarnessArtifactEvent`.

## Canvas (editable artifacts over this catalog)

Eclipse Canvas gives the catalog an editor without adding a second store. A
canvas document **is** an ordinary catalog entry: its bytes are canonical UTF-8
text and its revisions are the artifact's immutable versions. Its canvas kind
(`document`/`code`/`visual`) and optional `language` are stored in the artifact's
`metadata` under the key `canvas`, and an artifact detail whose metadata carries
that key shows an **"Edit in Canvas"** action that opens the artifact **inline in
the ChatBot tab** (there is no separate Canvas surface). `CanvasService`
(`python/harness/canvas/service.py`) is the ONE canvas writer over
`ArtifactService`; saves are revision-guarded (a stale save is `409
CANVAS_CONFLICT`), and AI edits are typed operations the server re-applies to
current bytes so client content is never trusted. Because canvas artifacts are
ordinary entries, they inherit owner scope, preview, download, versions, tags,
archive and reconciliation unchanged.

Full design, routes and the operation contract: `docs/canvas.md`; ADR-049.

## Authorization

Every `/artifacts/*` route (reads AND mutations) carries `require_operator`
(loopback or the runtime secret), and every query is scoped by `ownerId` (the
front door passes `x-harness-user`, defaulting to `local`). A caller can never
read, preview or download another owner's artifact â€” not by id, not by search, not
by thumbnail. Storage keys are validated against traversal, absolute paths and
symlink escape. Untrusted content is never executed; HTML/SVG is served as a
download and never rendered in the app origin.

## Media playback (video/audio)

A video artifact's thumbnail is a REAL frame: the video layer registers an
FFmpeg poster extractor on the preview engine at boot (the artifacts layer
holds no video import), and a missing extractor or frame is an honest
`UNSUPPORTED`, never a placeholder image. For inline playback the download
route additionally supports:

- `Range` requests â†’ `206` + `Content-Range` + `Accept-Ranges: bytes` (so a
  player can seek; an unsatisfiable range is `416` with `bytes */<size>`), and
- `?inline=1` â†’ `Content-Disposition: inline` instead of `attachment`.

The bytes are identical and the authorization is unchanged â€” the Next proxy
forwards the client's `Range` header and the upstream range/stream metadata.
Artifacts registered by the video pipeline also carry a `conversationId`
(when the requesting conversation supplied one), so the catalog can be
filtered by the conversation a render came from.

## Reconciliation

`ArtifactService.reconcile()` is bounded and idempotent: it flags rows whose
storage object is gone as `MISSING`, recovers rows whose object reappeared, and
(opt-in) verifies checksums. With `discover`, it registers new files found under
the bounded workspace artifact directories. With `purge_expired`, it permanently
removes soft-deleted artifacts whose retention deadline (`retentionUntil`, else
`deletedAt + HARNESS_ARTIFACT_RETENTION_DAYS`) has passed â€” never ACTIVE/ARCHIVED
rows. A background reconciler runs reconcile+discover+purge every
`HARNESS_ARTIFACT_RECONCILE_SECONDS` (default 900, disable with
`HARNESS_ARTIFACT_RECONCILE=0`; disable purge with `HARNESS_ARTIFACT_AUTO_PURGE=0`).
On-demand: `POST /artifacts/reconcile`.

## Configuration

| Env | Meaning |
|---|---|
| `HARNESS_ARTIFACT_ROOT` | the storage root (default `<repo>/.black-eclipse/artifacts`) |
| `HARNESS_ARTIFACT_RECONCILE` | `0` disables the background reconciler |
| `HARNESS_ARTIFACT_RECONCILE_SECONDS` | reconciler interval (floor 60s) |
| `HARNESS_ARTIFACT_RETENTION_DAYS` | grace period before a soft-deleted artifact is auto-purged (default 30) |
| `HARNESS_ARTIFACT_AUTO_PURGE` | `0` disables automatic purge of expired soft-deleted artifacts |
| `AGENT_MEMORY_DB_PATH` | the catalog database (the ONE shared harness DB) |

## Tests

```
scripts/vendor/python/python.exe -m pytest python/tests/test_artifacts_store.py \
  python/tests/test_artifacts_security.py python/tests/test_artifacts_tools.py \
  python/tests/test_artifacts_api.py -v
npx vitest run src/lib/harness/artifacts-browser.test.ts src/app/api/artifacts/route.test.ts
```

## Realtime

Artifact lifecycle mutations publish canonical `artifact.*` events on the ONE
Event System bus (`event_system/registry.py`, `artifact` namespace) so an operator
console or a future live subscriber can react; the Artifact Center UI refreshes on
a bounded poll and recovers authoritative state by re-querying the API (so a
dropped realtime channel never leaves a stale view).

## The PDF viewer (W12)

A PDF artifact is no longer a 320px `<iframe>`. The runtime exposes three
read-only, operator-gated routes over the stored bytes:

| Route | Returns |
|---|---|
| `GET /artifacts/{id}/pdf` | page count, per-page point sizes (capped at 500), renderer + `textLayer` |
| `GET /artifacts/{id}/pdf/pages/{n}?scale=` | one page as PNG; the scale is clamped (0.5–3, ≤40MP per page) |
| `GET /artifacts/{id}/pdf/pages/{n}/text` | the page's text grouped into lines with normalized 0..1 boxes |

`python/harness/artifacts/pdf_viewer.py` owns the reading: `pypdfium2` supplies
the page text boxes (`get_charbox`); lines are grouped by vertical centre and
whitespace never starts a new line. A PDF without a text layer still rasterizes
and the viewer says so. A corrupt file, a non-PDF artifact and an out-of-range
page are named errors (`PDF_INVALID`, `PDF_NOT_A_PDF`,
`PDF_PAGE_OUT_OF_RANGE`, `PDF_RENDER_UNAVAILABLE`), never a blank frame.

`src/components/artifacts/pdf-viewer.tsx` fetches metadata once and only the
pages in `pageWindow(current)`, so a 200-page file opens on page 1 and page 150
is fetched on demand. It renders the raster plus absolutely positioned line spans
(native selection), with prev/next, a page field, a page rail, 50–300% zoom
(bounded raster scale) and a "Quote in chat" action. The quote is a normal
`MessageQuote` with `source` = `name · p. N`; the Artifacts screen passes it to
the chat composer (`acceptQuote`) and switches to the chat tab, where the harness
preamble names the document and page. The shared preview renderer lives in
`src/components/artifacts/artifact-preview.tsx`, so the right-side report dock
(`docs/canvas.md` → generated reports auto-open) uses the same PDF/HTML/media
preview instead of a second viewer.

Tests: `python/tests/test_pdf_viewer.py` (metadata, text boxes, out-of-range,
corrupt, render, API), `src/lib/artifacts/pdf-viewer.test.ts` (page/zoom/window/
quote arithmetic) and `src/components/artifacts/pdf-viewer.test.tsx` (SSR shell).
On a generated 200-page PDF: metadata 89 ms, page 150 raster 121 ms, page 150 text
2 ms — first page time does not depend on page count.

## Share links and comments (W14)

`python/harness/sharing/` adds a review surface without a second run pipeline.

- **Token.** `create_share` returns `v1.<opaque-id>.<hmac>` exactly once. Only the
  SHA-256 hash is stored; the token names no artifact, owner or email. TTL is
  60s?30d, and revoke/expiry are checked on every resolve. Each resolve is
  audited (`open`/`revoke`/`comment`) with a timestamp only, and is rate-limited
  per token (`SHARE_RATE_LIMITED`).
- **Default off.** Public `GET /share/{token}` and `POST /share/{token}/comments`
  return `SHARE_DISABLED` unless `HARNESS_SHARE_LINKS=1`. The management routes
  (`/shares`, revoke, list/queue comments) stay operator-gated; a download through
  a share still requires the runtime's operator transport.
- **Comments.** An anchor is exactly one of `pdf_page` (page 1?5000),
  `chart_point` (series/x/y) or `html_element` (short selector). Bodies are
  non-empty and capped at 4,000 characters; each link caps at 500 comments.
  `mark_queued` is the ONE transition from `open` to `queued` (a second call is
  `SHARE_COMMENT_ALREADY_QUEUED`) and `comment_prompt` builds the chat turn that
  names the document and anchored page/point. The front door sends that prompt
  through the normal chat/run route.
- **Routes.** `python/harness/routers/sharing.py` (`/shares*`, `/share/{token}*`),
  included by `main.py`.
- **UI (2026-11-29).** The Artifact Center drawer has a **Share** panel
  (`src/components/screens/artifacts/share-panel.tsx`) that creates 1/7/30-day
  links, shows the token ONCE with a copy action, lists expiry/access state and
  revokes; comments can be anchored to a PDF page (defaulting to the page the
  viewer is on), a chart point or an HTML selector, and "Send to chat" queues the
  one turn. The owner comment route (`POST /shares/{id}/comments`) uses the same
  validation as the public token route. Front door `/api/harness/shares/**`.
- **Deliver to a channel (2026-11-29).** `POST /shares/{id}/deliver`
  `{kind, externalChat}` mints a FRESH 7-day link (the original token is never
  stored) and sends its absolute URL plus the artifact name through the existing
  channels service. `HARNESS_SHARE_BASE_URL` must name an address recipients can
  reach; a loopback-only URL is refused (`SHARE_BASE_URL_UNSET`), and an absent
  channel layer is `CHANNELS_UNAVAILABLE`. A send failure is returned as
  `success: false` with the provider reason, never faked.
- **Picker (2026-11-29):** the Share panel has a channel picker (Slack/Discord/
  Telegram), destination field and Send action; it reports the fresh URL or the
  provider refusal. A loopback-only base URL is named in the form hint.
- **Non-loopback gate (C12, 2026-11-29).** `/share/{token}` and its comment
  route allow loopback unchanged. Beyond loopback they deny by default: the
  request Host must be in `HARNESS_SHARE_ALLOWED_HOSTS` (comma list, exact) and the
  caller must have a verified identity; otherwise `SHARE_HOST_NOT_ALLOWED` (403)
  or `SHARE_AUTH_REQUIRED` (401). A loopback bypass cannot be triggered by a
  spoofed Host header because the peer address is checked first.

Tests: `python/tests/test_sharing.py`.
