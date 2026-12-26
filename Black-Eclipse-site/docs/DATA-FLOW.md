---
title: Data Flow
status: Current
last-verified: 2026-11-28
---

# Data Flow

**Who this is for:** anyone asking "where does this number come from, and why is
it old?" This is the doc to read before debugging anything data-related.

## The one diagram to remember

```
   EXTERNAL SOURCES
   TradingView scanner · yfinance bridge · RSS feeds ·
   crypto APIs · macro providers · user API keys
              │
              ▼  (scheduled, in-process)
   ┌──────────────────────────────────────────────┐
   │  INGESTION — src/lib/scraper/, lib/news/      │
   │  upsert-only, idempotent, batched,             │
   │  timezone-aware (skips closed markets)         │
   └──────────────────────────────────────────────┘
              │
              ▼
   ┌──────────────────────────────────────────────┐
   │  JDDS — jdds.db (SQLite)                      │
   │  Assets · Prices · IndexQuote · NewsItem ·    │
   │  MacroSeries · research memory · journal       │
   └──────────────────────────────────────────────┘
              │
              ▼  (read-only, on request)
   ┌──────────────────────────────────────────────┐
   │  API ROUTES — src/app/api/**                  │
   │  query JDDS, shape a JSON response            │
   └──────────────────────────────────────────────┘
              │
        ┌─────┴─────┐
        ▼           ▼
   DataHub topics   direct fetches
   (dashboard)      (screens)
        │
        ▼
      SCREENS
```

The rule that follows from this: **screens never call a data provider.** If a
screen needs a number, it either reads JDDS through an API route, or subscribes
to a DataHub topic that wraps that route.

## Operator data sources (the connector tier)

Beyond the built-in scraper, the operator can connect their own REST API. That
path is a **separate tier**, not a replacement for the scraper chain:

```
Widget → DataHub topic → GET /api/data/[capability] → resolver
       → scraper | operator connector → real data | UNAVAILABLE
       → DataHub → Widget     (route-level demo fallbacks stay in their routes)
```

`GET /api/data/[capability]` resolves capability → connector server-side and
returns `{ ok, data, provenance, source, retrievedAt }`. DataHub passes
`provenance` through (it does not infer a tag for connectors); `CUSTOM` means the
row came from an operator data source.

Custom API responses are mapped into **`CustomDatasetRecord`**, never into
`Asset`/`Price`/`Candles`. `(datasetId, recordKey)` is unique, so re-importing
the same response upserts. Imports report `written` / `extracted` / `rejected` /
`deduped` rather than a bare success — a partially-imported response says so.

A pull may be **multi-value**: a parameter like `symbol=BTC,ETH,SOL` becomes one
request per value, capped at 25 with the overflow reported. Datasets with
`refreshEnabled` are re-pulled in the background on their own cron, which yields
to the scraper's whole-market jobs. See
[`ARCHITECTURE.md`](./ARCHITECTURE.md) → "The Universal Data Connector Layer"
and ADR-010.

## Fundamentals (the merging provider tier)

Fundamentals is a second, additive provider tier. Where the connector tier picks
one connector per capability, fundamentals MERGES complementary providers:

```
GET /api/fundamentals?symbol=AAPL&market=US
  → fundamentals.get()                     (src/lib/fundamentals/index.ts)
     → configuredProviders()  SEC → FMP → Yahoo (authority order)
     → buildSnapshot()        first provider with periods = primary statements,
                              others fill quote / valuation / earnings / ownership
     → normalize + compute    Eclipse schema + derived metrics + insights
  → FundamentalsCache (JDDS, @@unique([symbol, market]))  + in-memory map
  → FundamentalsSnapshot → Fundamentals UI
```

**Caching:** fresh (< 24h) served directly; stale served immediately with a
background refresh (stale-while-revalidate); > 7 days blocks. A provider outage
returns the stale snapshot, never a blank page. `FundamentalsCache.payload` is
the full UI-ready JSON document; `primarySource` records the statement provider.

**Sources:** SEC EDGAR (US, keyless, authoritative filings + XBRL), Yahoo
(yfinance bridge, global fallback), Financial Modeling Prep (optional key,
normalized fundamentals + estimates). Non-US markets skip SEC. See
[`ARCHITECTURE.md`](./ARCHITECTURE.md) → "Fundamentals".

## Ingestion — how data gets into JDDS

Everything is an **upsert**, never a blind insert. Re-running an import updates
in place, because the schema enforces uniqueness:

- `Asset` — unique on `[marketId, symbol]`
- `Price` — one row per `assetId` (latest price only)
- `IndexQuote` — unique on `[marketId, symbol]`
- `NewsItem` — unique `dedupKey` (hash of url/headline)

### Price data

`src/lib/scraper/` is the engine. Key pieces:

- `price-scraper.ts` — `runPriceScraper`, `refreshMarketBatch`. Routes each
  market to the right fetcher.
- `fetchers/tradingview.ts` — whole-market scans. One request prices an entire
  market (~1s). This is the primary path and covers markets Yahoo misses.
- `fetchers/yfinance.ts` + `scripts/yfinance_bridge.py` — batched bridge for
  markets TradingView covers poorly. Optional Python dependency.
- `fetchers/http.ts`, `fetchers/browser.ts` (Playwright), `fetchers/scrapling.ts`,
  `fetchers/crypto.ts` — the fallback chain.
- `SourceHealth` records success/fail counts per strategy so the chain can learn
  which source is reliable and self-heal. The bridge writes it under ONE canonical
  route key `(source × market × assetClass × capability)` — market/asset-class are
  normalised to a closed vocabulary and provider ids aliased to one source each
  (`src/lib/harness/health-key.ts`, ADR-H85), so production traffic and the
  `research_health` probes land on the same row instead of fragmenting.
- `csv.ts` — CSV/API imports write `Price.source = 'csv'` instead of `'scraper'`.

**`Price.source` is the provenance field.** `'scraper'` = live scrape;
`'csv'` = imported. Use it to distinguish fresh from imported data.

**Read-through live quotes (`/api/quote`).** The background cycle writes `Price`
on a ~15-minute cadence, so serving that row alone made every 30-second consumer
poll (chart panels, the header ribbon, portfolio) return the same up-to-15-min
number. `scraper/live-quote.ts` adds a bounded read-through: when the stored row
is older than `STORED_QUOTE_FRESH_MS` (60s), it fetches the live price directly
from Yahoo's chart `meta.regularMarketPrice` (one browser-UA HTTP request, **no
Python spawn**) with a 15s shared cache + in-flight dedup, so N clients share one
upstream call. `scraper/yahoo-chart.ts` holds the single chart-fetch / ticker-
candidate implementation (shared with `/api/price-history`). A failed read-through
returns nothing and the stored row is served under its real `source`/`updatedAt`
— never fabricated; indices stay on `IndexQuote`, PSX on its own endpoint.

**Batched history for portfolios.** A portfolio/watchlist makes ONE
`POST /api/price-history/batch` with `{ symbols: [{ symbol, market }], range? }`
and receives `{ seriesBySymbol: { [symbol]: <the per-symbol payload> } }`. The
route fans the same per-symbol path (cache, market discovery, snapshot fallback)
out server-side, so N holdings no longer become N browser requests (the browser
caps a host at ~6 concurrent connections, which serialized the tail).

### Universe data

- `universe-sync.ts` — scans TradingView markets, upserts new listings, and
  deactivates symbols that miss repeatedly. Runs daily so IPOs appear on their own.
- `scripts/import-*.js` — one-off universe seeders per market
  (`import-psx.js`, `import-india.js`, `import-china.js`, `import-japan.js`, …).

### News

`src/lib/news/ingest.ts` fetches ~55 RSS feeds, enriches each item (ticker guess
validated against the JDDS universe, sentiment via `src/lib/sentiment.ts`),
upserts with a `dedupKey`, and prunes items older than 14 days. `/api/news` then
reads the DB instead of hitting feeds per request.

`src/lib/news/cluster.ts` collapses near-duplicate headlines into one story with
`sourceCount` (word-level Jaccard, ±36h window). `sourceCount` is both a display
badge and the corroboration signal for ranking.

`src/lib/news/importance.ts` is a pure, deterministic scorer
(`0..100` + `critical|high|medium|low`) over tier, corroboration, recency,
category, event keywords and the user's watchlist/holdings. It returns the
`reasons[]` shown in the UI and never invents a direction or a target. `/api/news`
scores the page it returns and accepts `sort=importance` + `minImportance`;
`/api/news/alerts` returns the strongest recent stories plus upcoming
high-impact releases (suppressed when the calendar source is `unavailable`).
The News tab ranks those stories into the main feed (`sort=importance`,
most-critical first) instead of rendering a separate band; a root-mounted
`src/lib/notifications/news-watcher.tsx` polls the same endpoint (first poll
seeds the seen set without backfilling history, then announces new
`critical`/`high` stories and imminent releases into the header ledger on the
`news` tab).
`/api/news/alerts/policy` stores the background push policy.

The client delivery half is configured in Settings › News › Pop-ups &
notifications (`src/lib/news/notification-prefs.ts`, `be_news_notify_v1`):
background watch, pop-up card, desktop notification, alert sound, upcoming
releases, watchlist-only and minimum score. The watcher honours them through
`NotificationRequest.toast`/`desktop`/`sound`; the ledger entry is still
written while the watch is on. The same Settings section edits the News tab's
card layout (`src/lib/news/card-settings.ts`, `be_news_card_settings`), and an
emitted `be:news-card-settings` event keeps a mounted News tab in sync.

After each ingest, `src/lib/news/alert-scan.ts` scores recent rows and pushes
`high`/`critical` stories through the existing alert channels. It is disabled by
default, seeds a baseline on its first run (no backlog replay), dedupes by story id,
honours quiet hours, and records a durable `PriceAlertEvent` with
`alertId = "news-alerts"` so in-app notices work without a synthetic watch.

### Macro

`src/lib/economics/` fetches macro series, caches them in `MacroSeries` as JSON
(`cacheKey` = source + params hash) so the Economics page loads from JDDS.

The **economic calendar** merges two sources instead of inventing a schedule:
the Fincept release mirror (actual/forecast/previous values) and official
institution schedules. `src/lib/economics/calendars/` has one adapter per source,
each reading the institution's own page: `fomc.ts` (Federal Reserve meeting
calendar, preserving its tentative marker), `bls.ts` (CPI, Employment
Situation, PPI, JOLTS, ECI, Real Earnings, Import/Export Prices and Productivity
& Costs release dates/times), `bea.ts` (GDP + PCE), `census.ts` (Advance
Retail Sales), `ecb.ts` (Governing
Council decision days), `boe.ts` (MPC dates) and `boj.ts` (MPM dates). `index.ts`
fans out independently, so one institution's outage is a warning, not a blank
calendar. `mergeOfficialEvents` upgrades a mirror row's date to the official one
without discarding its values, matching by release family (CPI, NFP, GDP, PCE,
FOMC, ECB, BoE, BoJ) rather than exact title. If both sources fail the route
serves the last-known-good calendar as `source: "cached"`, or
`source: "unavailable"` with an empty list when there is none — there is no
synthetic-date fallback. The API filters to a request horizon
(`/api/economics/calendar?days=7|30|90|all`, default 30) so a past mirror row is
never presented as upcoming; the cached payload stays the full feed and the
filter runs per request. `?past=1` instead returns the last `days` of releases,
newest first, so the UI can offer an Upcoming/Released toggle with actuals.

Slow-moving snapshot and calendar payloads are also persisted in `SystemConfig`
(`src/lib/economics/state-cache.ts`). A provider gap is backfilled from the last
confirmed value and labelled `CACHED` with its confirmation date; a fresh
provider value is never overwritten. `?refresh=1` on the snapshot and calendar
routes bypasses the in-memory SWR cache, and the snapshot header summarises how
many metrics are LIVE, WEB, CACHED or UNAVAILABLE.

Every macro print also has a **structured World Bank fallback**
(`worldBankLatest` in `src/lib/economics/snapshot.ts`): a failed/missing FRED
series is filled from the official WDI indicator (CPI, real GDP growth,
unemployment) for every covered economy, in one multi-country request per
indicator, and labelled `World Bank · <indicator>` with its annual vintage. The
snapshot therefore covers the US, UK, Euro area, Japan, Canada, India, Pakistan,
China, Germany, France, Brazil, Mexico, South Korea, Australia, Turkey, South
Africa, Indonesia, Saudi Arabia, Russia, Nigeria and Argentina without inventing
a value; a country with no official row still renders `unavailable`.

When a structured snapshot metric is still missing, `src/lib/economics/enrichment.ts`
applies the screener's search pattern: web search → keep official statistical
hosts only (BLS, BEA, FRED, central banks, national statistics offices) → fetch
the page → extract a labelled, range-checked number and date. A `WEB_SPECS` map
covers every snapshot metric family — policy rates, CPI, unemployment, GDP, the
US 10Y and the payroll level (thousands) — so a provider outage degrades to an official-page value rather than
a blank card. Such values carry `state: "WEB"` plus the source URL; they never
replace a `LIVE` structured value and are refused when the label/number/date
triple is not deterministic. At most eight gaps are enriched per snapshot.
Operators can correct a discontinued or renamed FRED id without a code change via
the `SystemConfig` key `econ:fred-series-overrides`
(`{ "<metric id>": "<FRED id>" }`); the effective id is what the card reports.

### SEC filing index

`src/lib/harness/data-bridge/data-bridge-filings.ts` (`sec_filing_list`) reads EDGAR's
submissions index (form, filed, period, accession, primary document). The native
route `GET /api/stocks/[symbol]/filings` wraps it with rate limiting and a
30-minute cache; the Fundamentals panel renders the same data in its **Filings**
tab (`src/components/screens/fundamentals/filings-section.tsx`). SEC EDGAR covers
US issuers; a market without a filing adapter returns `not_covered`, and a filing
without a provider-published document renders no link. The company detail also
renders this section standalone when a symbol has no fundamentals, because the
filing list does not depend on statement data.

Pakistan is the first non-US market with a real filing list:
`src/lib/fundamentals/filings/psx-announcements.ts` reads the PSX company page's
`#announcements` tables (Financial Results, Board Meetings, Others) into the
same `{ form, filed, accession, document, description }` row shape. The
per-company route branches to it when `market=PK`; it never falls back to
pretending financial periods are filings, and a market with no adapter still
returns `not_covered`.

Filing-list coverage is currently **US (SEC EDGAR)** and **PK (PSX)**. Other
markets return `not_covered` with an explicit message; they need a real
per-exchange adapter because the keyless public routes are either absent
(Companies House requires a key and a company-number mapping) or blocked/
session-gated (NSE/BSE, ASX, EDINET).

For a market-wide view, `src/lib/economics/sec-filings-feed.ts` parses EDGAR's
current-events Atom feed (`browse-edgar?action=getcurrent&output=atom`) into
company, CIK, form, filed date/time, item summary and the filing index URL.
`GET /api/economics/filings?form=8-K&limit=40` serves it with a 3-minute cache,
and the Economics **SEC Filings** tab (`filings-feed.tsx`) renders the newest
filings with form filters. The form is applied at the source; an unparseable
entry is dropped, never guessed. The route enriches rows with a ticker via the
cached SEC `company_tickers` reverse map (CIK→ticker); unmapped issuers keep a
null ticker, and a known ticker links to that symbol's chart. The same feed
powers the Command Center **Recent SEC Filings** widget; one DataHub topic per
form (`sec:filings:<form>`) lets the widget's config switch between 8-K, 10-K,
10-Q, S-1, 13F, Form 4 and the unfiltered feed.

The same tab offers **full-text search** over every filing.
`src/lib/economics/edgar-search.ts` queries the SEC's official index
(`efts.sec.gov/LATEST/search-index`), normalizes hits to the same filing shape,
and builds document URLs only from the SEC's own accession + filename pair.
`GET /api/economics/filings/search?q=...&forms=8-K,10-K&start=...&end=...`
returns `{ filings, total, query }` with a 3-minute cache; short queries and
malformed dates are rejected before any network call. The filings tab exposes
the form and date-window controls; search results are limited to the same page
size as the latest feed.

The latest-feed route persists its last good result in `SystemConfig`, so a
restart or provider outage serves the previous feed marked `cached`. Both the
feed and search accept `?refresh=1` to bypass their in-memory caches. The
per-company panel exposes the form/category filter and a filed-date range; PSX
uses the same controls with its three announcement categories.

### Investor Eye world state

`src/lib/investor-eye/` is its own ingestion tier (ADR-011). Per cycle it runs
each configured `EventSource` (GDELT, USGS, the stored RSS corpus, NASA FIRMS)
through the shared `safeGet` transport, normalizes records into
`NormalizedEvent`s, clusters/dedupes them, then:

- upserts into `GeopoliticalEvent` on the unique `dedupKey` (idempotent),
- records one `SourceRun` per source (received/accepted/rejected + error),
- assembles markets from the **existing** `IndexQuote` + yfinance path,
- caches the assembled state (SWR, 3 min) and persists a last-known snapshot in
  `SystemConfig`.

FIRMS is the one source that aggregates *before* the event model: ~25,600 raw
single-pixel detections become ≤400 grid clusters (real detection count + summed
FRP), because the raw row count must never reach the database or the browser. A
fire cluster's country comes from `admin-boundaries.ts` (point-in-polygon against
the shipped Natural Earth GeoJSON), not a centroid guess.

Governance metadata (licence, commercial-use, attribution, rate limit) lives
alongside in `source-catalog.ts`; `/api/investor-eye/health` joins it onto the
`SourceRun` accounting for the Data Sources panel, and a test enforces that every
registered source has an entry.

A failing source is reported as `UNAVAILABLE` and the rest of the feed still
serves. `/api/investor-eye/state` returns the assembled payload; the client
reads it through DataHub topics. The world-state cron runs in-process from
`instrumentation.ts` and skips a tick while the scraper holds the write path.

## Background schedules (what makes data "current")

| Job | Default | Where | Notes |
|---|---|---|---|
| Price refresh | 15 min | `be-server/src/background_tasks.rs` | Round-robin, 4 markets/tick, open markets only |
| Universe sync | daily | `be-server/src/background_tasks.rs` | TradingView-covered markets |
| News ingest | 5 min | `be-server/src/news_ingest.rs` | Idempotent, retention-pruned (channel alert scan not ported; opt-in) |
| Boot warm-up | once | legacy `scraper/scheduler.ts` | Not ported after Next retirement |
| Alert poll | per-watch | `be-server/src/alert_engine.rs` | Evaluates condition trees, active watches resumed at boot |
| Dataset refresh | per-dataset (≥5 min) | `be-server/src/background_tasks.rs` | Operator connectors |
| Investor Eye ingest | 10 min | `be-server/src/investor_ingest.rs` | GDELT/USGS/EONET/news → normalized events (FIRMS not ported) |
| Workflow schedules | 60 s | `be-server/src/workflow_schedules.rs` | Due schedules claimed and run |
| Journal broker sync | opt-in links (5 min) | `be-server/src/background_tasks.rs` | Read/projection only |
| Rolling JDDS backup | daily | `be-server/src/background_tasks.rs` | `VACUUM INTO`, keep 5 |

### Why markets are skipped

`isMarketOpen()` reads `Market.timezone`, `openHour`, and `closeHour` and skips
closed markets (and weekends) to save provider quota. It is deliberately
conservative: **unknown hours, invalid timezones, or DB errors all resolve to
"open"**, so a data gap can never silently stop refreshing. Crypto is always open.

### Why bulk writes are chunked and slept

better-sqlite3 is **synchronous**. A large batch of writes blocks every other
request until it finishes. That is why:

- `yieldToEventLoop()` is called between write chunks,
- the scheduler sleeps between markets (3–4s),
- warm-up, sync, and scrape jobs are mutually exclusive via flags,
- there is a boot grace period before the first heavy job.

If you add a bulk job, follow those same rules or you will freeze the site.

## Serving — how data reaches the screen

### Path A: DataHub (dashboard, rail, and widgets)

1. A module registers a topic: `registerTopic(jsonTopic('market:indices:US', '/api/indices?market=US', { ttl, interval }))`.
2. A component calls `useTopic<T>(id)`.
3. The hub fetches once per topic, caches for `ttl`, refreshes every `interval`.
4. Every subscriber gets the same entry; hidden widgets unsubscribe and stop the
   timer.

`market:indices:US` is registered in `stock-chat.tsx` directly so the Aurora glow
has sentiment data on every tab, even cold-booting into chat. The Market Regime
glow/panel subscribes to `regime:<scope>:<market>` topics (`/api/regime`), which
read JDDS server-side and are keyed per scope/market.

### Path B: Direct fetch (full-page screens)

Screens like the screener, news, journal, and economics call their API route and
manage their own pagination/state. The screener filters, **sorts**, and paginates
**server-side** — never pull the whole universe client-side. `/api/stocks`
accepts `sort`/`dir` and orders the full market before slicing, so a column-sort
click must reset the client page cache and is not re-applied to the returned
page. Independent `OR` filters (`type`, `search`) are ANDed together, and
`Asset.country` is normalized through `countryToMarketId` and sector/industry
through `src/lib/screener/taxonomy.ts` because JDDS was populated from multiple
import sources: country is stored inconsistently ("US" vs "United States") and
the same sector appears under synonym labels ("Financials" vs "Financial
Services"). Sector/industry dropdown options are scoped to the active type filter
(so ETF categories and the "Equity" asset class never leak into the Stocks
dropdown), and a null classification is offered as "Unclassified".

## The staleness story (be precise about this)

There are several distinct "this data is old" cases. Do not conflate them:

| Case | How it shows up |
|---|---|
| Market closed | Prices are last-close; refreshing would be pointless |
| No universe imported | Screener falls back to demo data behind a `DEMO` banner |
| Imported CSV/API data | `Price.source = 'csv'` |
| Topic fetch failed | DataHub entry is `UNAVAILABLE` |
| Feed unreachable | News falls back to its mock/empty source field |

The product rule stands: **never present stale or simulated data as live.**

## Data shape contracts (do not break silently)

- `/api/news` → `{ news, source: 'jdds' | 'error', pulse, newsScore, lastIngestAt,
  pagination }`; each row carries flattened importance fields
  (`importance`, `alertLevel`, `importanceReasons`, `isBreaking`, `confidence`,
  `direction`, `horizon`, `invalidates`, `affected`). Query: `sort` (`newest` |
  `oldest` | `importance`), `minImportance`, `tickers` (filter + watchlist
  context), `portfolio` (holdings context only), `page`, `limit` (1–200). The
  feed clusters same-story rows before paging, so `pagination.total` is the
  clustered total inside the ranking window (400 for `importance`, a fixed 600
  otherwise) — not the raw `NewsItem` count.
- `/api/news/alerts` → `{ alerts, upcoming, calendarSource, threshold,
  lookbackHours, lastIngestAt, source }`. `upcoming` is empty when the calendar
  is only the placeholder fallback.
- `/api/news/alerts/policy` → `{ policy }`; POST accepts a partial
  `NewsAlertPolicy`.
- `/api/notifications` (POST) → `{ saved }`. Body `{ items: NotificationInput[] }`
  (or a single object). Rows upsert into `AppNotification` by the producer's
  stable id, so replays/backfills never duplicate. `kind` is one of
  `alert|task|approval|agent|bot`; unknown kinds fall back to `alert`.
- `/api/alerts/history` → `{ alerts, total, capped, range }`. Query: `q`
  (title/body/symbol contains), `kind`, `tab`, `range` (`24h|7d|30d|all`),
  `limit` (1–200), `offset`. The rows union `AppNotification` with the price
  engine's `PriceAlertEvent` log (deduped by id) and are returned newest-first.
  The union is computed inside a bounded window (up to 2000 rows), and `total`
  is that window's row count, so offset paging never promises rows it cannot
  return.
- DataHub entry → `{ data, source: DataSource, updatedAt, error?, sourceId? }`
  where `DataSource` is
  `LIVE | CACHED | HISTORICAL | DEMO | ESTIMATED | CUSTOM | UNAVAILABLE`
- `/api/data/[capability]` →
  `{ ok, capability, data, provenance, source, retrievedAt, error }`
- Screener symbols are stored **uppercase**; normalize input with
  `.toUpperCase()` (SQLite via Prisma does not support `mode: "insensitive"`).

## Where to look when data is wrong

1. Is the market open? → `isMarketOpen()` / stored market hours.
2. Did a job run? → `CronJob.lastRunAt` / `nextRunAt` in JDDS, scheduler logs.
3. Is there a row at all? → query `Asset` / `Price` for that `marketId`.
4. Is it stale by design? → check `Price.source` and `Price.updatedAt`.
5. Did the route fail? → check the DataHub `source`/`error`, then the API route.
6. Is it a known gap? → check the owning subsystem doc mapped in
   [`NAVIGATION.md`](./NAVIGATION.md) and its source/provenance tests.
