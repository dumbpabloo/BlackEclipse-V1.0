---
title: Firecrawl Alexandria & Self-Hosted Scraping Integration
status: Current
last-verified: 2026-12-18
---

# Firecrawl Alexandria & Self-Hosted Scraping

**Who this is for:** anyone configuring, extending, or debugging Firecrawl Alexandria (structured financial data) or self-hosted open-source Firecrawl (free web scraping) in BlackEclipse.

BlackEclipse keeps **free self-hosted web scraping** and **paid credit-based Alexandria structured data** strictly separated:

| Surface | Env / Vault Key | Cost Model | Transport |
|---|---|---|---|
| **Self-Hosted Firecrawl** | `FIRECRAWL_SELF_HOSTED_URL` (e.g. `http://localhost:3002`) | **FREE** (`0` credits, never calls Firecrawl Cloud) | `data-bridge-firecrawl.ts` → `/v2/scrape`, `/v2/map`, `/health/readiness` |
| **Firecrawl Alexandria** | `FIRECRAWL_API_KEY` | **PAID credits** (discovery is `0` credits; execution consumes team credits) | `data-bridge-alexandria.ts` → `POST /v2/search` (`sources: ["alexandria"]`), `POST /v2/scrape` (`alexandria: { ... }`) |
| **Per-Run Credit Cap** | `FIRECRAWL_ALEXANDRIA_MAX_CREDITS_PER_RUN` (default `25`) | Safety ceiling enforced by `AlexandriaCreditLedger` | `python/harness/retrieval/alexandria.py` |

## Secrets & Trust Boundary

- `FIRECRAWL_API_KEY` stays strictly in Node (`src/lib/provider-keys.ts` AES-256-GCM vault / `process.env`). It never crosses into Python.
- Python calls the read-only TS `DataBridge` capabilities (`alexandria_discover`, `alexandria_execute`, `firecrawl_self_hosted_health`, `firecrawl_self_hosted_scrape`, `firecrawl_self_hosted_map`), dispatched via `src/lib/harness/data-bridge/data-bridge-extensions.ts`.
- All returned Alexandria payloads are wrapped with `UntrustedContentBoundary`, assigned `contentTrust = "UNTRUSTED"`, hashed, and converted to `web_contracts.Evidence` via `python/harness/research/alexandria_evidence.py`.

## Free-First Routing & Credit Guard

1. Native free sources (`SEC` XBRL, `JDDS`, `LIVE_STRUCTURED`, `FRED` CSV) are ordered ahead of `ALEXANDRIA` in `python/harness/retrieval/authority.py`.
2. `ALEXANDRIA` is the primary candidate only for net-new datasets without a free native source (`earnings_transcripts`, `institutional_ownership`, `short_interest`, `dark_pool`, `analyst_ratings`) or as a fallback when free sources miss.
3. Discovery schemas are cached for 24h; execution responses are cached with dataset-appropriate TTLs (`60s` quotes, `12h` short interest/dark pool, `7d` filings/transcripts/statements). Cache hits spend `0` credits.
4. `AlexandriaClient.execute()` validates required options against the cached `inputSchema` and blocks calls that exceed `FIRECRAWL_ALEXANDRIA_MAX_CREDITS_PER_RUN` (`code: "credit_budget_exceeded"`).

## Global Equities & US-Only Scope

- `resolve_eodhd_symbol(symbol, market)` maps Eclipse market codes (`US`, `UK`/`LSE`, `DE`/`XETRA`, `FR`/`PA`, `JP`/`TSE`, `HK`, `CA`/`TSX`, `AU`/`ASX`, `BR`/`B3`, `IN`/`NSE`, `CH`, `SG`, `KR`, `MX`, `NL`, `IT`, `ES`) to EODHD suffixes.
- US-only providers (`SEC EDGAR`, `FINRA`) fail honestly with `UNAVAILABLE` (`"US issuers only"`) for non-US markets.

## Agent Tools

Registered on the single `ToolRegistry` via `python/harness/research/firecrawl_tools.py` (`FIRECRAWL_TOOLS`, allowlisted in `WEB_RESEARCH_TOOLS`):

- `alexandria_discover` — 0-credit dynamic tool discovery returning schemas and `creditsCost`.
- `alexandria_query` — schema-validated, cached, budget-guarded execution → `Evidence`.
- `financial_get_filings`, `financial_get_transcripts`, `financial_get_ownership`, `financial_get_microstructure`, `financial_get_analyst_ratings` — gateway-routed tools.
- `firecrawl_scrape`, `firecrawl_map` — FREE self-hosted Firecrawl v2 scraping/mapping.
- `financial_stock_research` — end-to-end dossier (`stock_research_workflow.py`) combining free-first baseline, optional Alexandria enrichment, point-in-time checks (`as_of`), conflict detection, Eclipse's existing `research.finance_analysis.security_analysis` engine, and a Free vs. Paid Credits breakdown.

## Self-Hosted Open-Source Setup (Free)

```bash
git clone --depth 1 https://github.com/firecrawl/firecrawl.git
cd firecrawl
# Set USE_DB_AUTHENTICATION=false and POSTGRES_PASSWORD=... in .env (loopback only!)
docker compose up --build -d
# Verify:
curl http://localhost:3002/health/readiness
```

Then set `FIRECRAWL_SELF_HOSTED_URL=http://localhost:3002` in **Settings → Data & Providers**. Self-hosted Firecrawl supports `/v2/scrape` and `/v2/map` (and `/v2/search` if paired with SearXNG), but does **not** include Alexandria or Fire-engine managed proxies.
