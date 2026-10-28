# Eclipse Mandates

Mandate and autopilot management for the Eclipse agent: budgets, risk profiles,
proposal approval, pause/resume, paper and live execution, and an audit trail.

Zero dependencies. Node 22+ with `node:sqlite`.

## Quick start

```
cd Black-Eclipse-site/services/eclipse-mandates
npm test
npm start
```

- Dashboard: http://127.0.0.1:8787/
- Health: http://127.0.0.1:8787/health
- Database: `data/eclipse.db` (override with `ECLIPSE_DB`)

The MCP server is already registered in `~/.minara/mcp/servers.json` and uses the
same database, so agent actions and the dashboard share state.

## Architecture

| File | Purpose |
| --- | --- |
| `src/service.js` | Mandate state machine, proposals, budget ledger, accounts, market, reconciliation |
| `src/risk.js` | Deterministic pre-trade checks and budget math |
| `src/executor.js` | Paper, signed webhook, and Binance Spot execution adapters |
| `src/planner.js` | Pluggable strategies (momentum) for scheduled autopilot |
| `src/scheduler.js` | Expiry, reconciliation, and planner ticks |
| `src/http.js` | JSON API, static dashboard, auth, rate limiting, idempotency |
| `src/mcp.js` | MCP stdio server exposing the tools below |
| `src/db.js`, `schema.sql` | Schema, presets, and migrations |

### Lifecycle

```
draft -> active -> paused -> active
             \-> halted -> active (acknowledge)
any non-revoked -> revoked
```

Proposals: `pending -> approved -> executing -> executed | failed`, or
`expired`, `rejected`, `cancelled`.

Budget is reserved when a proposal is created, committed on execution, and
released on rejection, cancellation, expiry, failure, or reconciliation.

## Dashboard

Mandate list, budget burn-down, limits, positions with mark price and P&L,
proposal inbox (approve / approve & execute / execute / reject), manual proposal
form with live preview, audit timeline, account update, and a global kill switch.

Auto-refresh pauses while the proposal form is being edited.

## HTTP API

All amounts are integers in minor units (cents).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | DB check, executing count; unauthenticated |
| GET | `/stats` | Counters by status |
| GET | `/metrics` | Prometheus text |
| GET | `/venues` | Registered venues and adapter kinds |
| GET/POST | `/risk-profiles` | `conservative`, `balanced`, `aggressive`, custom |
| GET/POST | `/mandates` | Create drafts |
| GET/PATCH | `/mandates/:id` | Update bumps version and cancels open proposals |
| POST | `/mandates/:id/activate` | Requires a non-empty allowlist |
| POST | `/mandates/:id/pause` | `{ flatten, reason }`; flatten liquidates |
| POST | `/mandates/:id/resume` | Paused only |
| POST | `/mandates/:id/halt` | Cancels open proposals |
| POST | `/mandates/:id/acknowledge` | Halted only |
| POST | `/mandates/:id/revoke` | Terminal |
| POST | `/mandates/:id/flatten` | Pause + liquidate |
| GET | `/mandates/:id/snapshot` | Everything the UI needs |
| GET/POST | `/mandates/:id/account` | Tracked equity, cash, peak, drawdown |
| GET | `/mandates/:id/ledger` | Append-only budget ledger |
| GET | `/mandates/:id/events` | Audit trail |
| GET | `/mandates/:id/executions` | Fills |
| GET/POST | `/mandates/:id/proposals` | List / create |
| POST | `/mandates/:id/proposals/preview` | Validate without persisting |
| POST | `/mandates/:id/autopilot` | Create and gate by automation level |
| GET | `/proposals/:id` | Fetch |
| POST | `/proposals/:id/approve` | `{ execute, actor }` |
| POST | `/proposals/:id/reject` | `{ reason }` |
| POST | `/proposals/:id/execute` | Approved only |
| POST | `/kill-switch` | Halt all active and paused mandates |
| POST | `/reconcile` | Resolve stale `executing` proposals |
| POST | `/market/prices` | `{ symbol, price }`; triggers stop-loss |
| GET | `/market/prices/:symbol` | `?history=1&limit=` |
| POST | `/market/quotes` | `{ symbol, bid, ask, bidSize, askSize }` |
| GET | `/market/quotes/:symbol` | Top of book |

Send `Idempotency-Key` on any POST to replay the first response.

## MCP tools

- Mandates: `mandate_list`, `mandate_get`, `mandate_create`, `mandate_update`,
  `mandate_activate`, `mandate_pause`, `mandate_resume`, `mandate_halt`,
  `mandate_acknowledge`, `mandate_revoke`, `mandate_snapshot`, `mandate_events`,
  `mandate_ledger`, `kill_switch`
- Proposals: `proposal_preview`, `proposal_create`, `proposal_list`,
  `proposal_get`, `proposal_approve`, `proposal_reject`, `proposal_execute`,
  `autopilot_run`
- Accounts: `mandate_account_get`, `mandate_account_update`
- Market: `market_record_price`, `market_get_price`, `market_record_quote`,
  `market_get_quote`
- System: `reconcile_executions`, `venue_list`, `system_stats`,
  `risk_profile_list`, `risk_profile_create`

Any tool accepts `idempotencyKey`.

## Execution venues

- `paper` (default): fills immediately at the order price, fee `feeBps`.
- `live` (webhook): POSTs `{ order, mandate, clientOrderId, ts }` to
  `ECLIPSE_BROKER_URL`; optional bearer token and HMAC signature.
  Set `ECLIPSE_BROKER_LOOKUP_URL` to a `GET ?symbol=&clientOrderId=` endpoint
  so reconciliation can recover ambiguous fills.
  Response: `{ orderRef, qty, price?, notional?, fees?, status? }`.
- `binance`: Spot market orders via `/api/v3/order`, HMAC-SHA256 signed.
  Buys use `quoteOrderQty`, sells use base `quantity`; symbol filters
  (`LOT_SIZE`, `MIN_NOTIONAL`) are cached from `exchangeInfo`; 429/418 are
  retried with `Retry-After`, and order lookup uses `origClientOrderId`.

Broker payloads are validated; partial fills are recorded and counted against
budget. `clientOrderId` is forwarded for exchange-side dedupe.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | HTTP bind |
| `ECLIPSE_DB` | `data/eclipse.db` | SQLite path |
| `ECLIPSE_TICK_MS` | `15000` | Scheduler interval |
| `ECLIPSE_STALE_EXECUTION_MS` | `300000` | Reconciliation threshold |
| `ECLIPSE_GLOBAL_EXPOSURE_CAP` | `0` (off) | Portfolio-wide exposure cap |
| `ECLIPSE_REQUIRE_QUOTES` | `0` | Reject proposals without a quote |
| `ECLIPSE_MAX_QUOTE_AGE_MS` | `60000` | Reject quotes older than this |
| `ECLIPSE_PRUNE_INTERVAL_MS` | `3600000` | Retention sweep interval |
| `ECLIPSE_PRICE_RETENTION_MS` | `604800000` | Market price history TTL |
| `ECLIPSE_IDEMPOTENCY_RETENTION_MS` | `604800000` | Idempotency key TTL |
| `ECLIPSE_EVENT_RETENTION_MS` | `0` (keep) | Audit event TTL |
| `ECLIPSE_DRAIN_MS` | `15000` | Shutdown wait for in-flight orders |
| `ECLIPSE_PLANNER` | off | `momentum` enables scheduled autopilot |
| `ECLIPSE_PLANNER_LOOKBACK` | `20` | Momentum SMA window |
| `ECLIPSE_PLANNER_THRESHOLD_BPS` | `100` | Momentum trigger |
| `ECLIPSE_PLANNER_TRADE_BPS` | `2500` | Fraction of budget per entry |
| `ECLIPSE_API_TOKEN` | empty | Bearer token for all API routes |
| `ECLIPSE_RATE_LIMIT` | `0` (off) | Requests per minute per IP |
| `ECLIPSE_CORS_ORIGIN` | empty | Allowed cross-origin dashboard origin |
| `ECLIPSE_ALERT_WEBHOOK` | empty | Alert POST target |
| `ECLIPSE_ALERT_SECRET` | empty | HMAC for `x-eclipse-signature` |
| `ECLIPSE_BROKER_URL` | empty | Webhook broker URL |
| `ECLIPSE_BROKER_VENUE` | `live` | Venue name for the webhook broker |
| `ECLIPSE_BROKER_TOKEN` | empty | Broker bearer token |
| `ECLIPSE_BROKER_SECRET` | empty | Broker HMAC secret |
| `ECLIPSE_BROKER_LOOKUP_URL` | empty | Broker order lookup endpoint |
| `ECLIPSE_BINANCE_KEY` | empty | Binance API key |
| `ECLIPSE_BINANCE_SECRET` | empty | Binance API secret |
| `ECLIPSE_BINANCE_URL` | `https://api.binance.com` | Override for testnet |
| `ECLIPSE_BINANCE_QUOTE` | `USDT` | Symbol quote suffix |
| `ECLIPSE_BINANCE_VENUE` | `binance` | Venue name |

## Operations

- **Kill switch**: dashboard button, `POST /kill-switch`, or MCP `kill_switch`.
  Halts all active and paused mandates and cancels open proposals.
- **Drawdown**: `POST /mandates/:id/account` recomputes peak and drawdown; an
  active mandate auto-halts above the profile limit.
- **Stop-loss**: `POST /market/prices` updates marks and halts on breach.
- **Reconciliation**: scheduler resolves `executing` proposals older than the
  threshold. It asks the venue (`origClientOrderId` for Binance, lookup URL for
  webhooks) before deciding: unknown stays pending, no fill releases budget,
  recovered fills are recorded and committed.
- **Retention**: the scheduler prunes market prices and idempotency keys after
  7 days. Set `ECLIPSE_EVENT_RETENTION_MS` to prune audit events.
- **Backups**: `npm run backup` writes a consistent `VACUUM INTO` copy to
  `backups/` (or pass a path). Keep the target on a different disk.
- **Shutdown**: SIGINT/SIGTERM stop the scheduler, close the listener, drain
  in-flight executions up to `ECLIPSE_DRAIN_MS`, then close the database.
- **Auth**: when `HOST` is not loopback, startup refuses to run without
  `ECLIPSE_API_TOKEN`. Terminate TLS at a reverse proxy; the app speaks HTTP.
- **Headers**: dashboard responses set CSP, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, and a `Referrer-Policy`. CORS is disabled
  unless `ECLIPSE_CORS_ORIGIN` is set.

## Docker

```
docker build -t eclipse-mandates .
docker run -p 8787:8787 -v eclipse-data:/data \
  -e ECLIPSE_API_TOKEN=change-me eclipse-mandates
```

`HOST` is `0.0.0.0` in the image, so the token is mandatory. Mount `/data`
for persistence and put TLS in front.

## Known limitations

- Quantities are integers. Instruments that trade in fractional base units
  need the quantity accounting refactored to a scaled/rational model.
- One shared API token, no per-user roles.
- SQLite is single-node; run one writer instance per database file.
- **Alerts**: halt, pause, revoke, flatten, stop-loss, and failed proposals are
  sent to the webhook with retries and optional HMAC.

## Tests

```
npm test
```

Covers lifecycle, risk limits, budget reservations, approval modes, pause and
flatten, stop-loss, stale quotes, planner scheduling, idempotency, ledger,
partial fills, reconciliation with broker lookup, pruning, migrations, restart
persistence, backups, auth, rate limiting, the MCP server, all execution
adapters, and a real headless-browser dashboard test
(Edge/Chrome, skipped if none is installed).
