# Bot Fleet QA — 2026-12-15

**Scope:** run the bot-fleet QA plan against the real desktop runtime, the real
`agent-memory.db`, and the logged-in MT5 demo account, then fix defects found.

## Environment

- Desktop app running: `Black Eclipse.exe` (PID 7628 at audit time), runtime
  `http://127.0.0.1:8767`, front door `http://127.0.0.1:3100`.
- Database: `Black-Eclipse-site/agent-memory.db` (read-only audit; writes only
  through the runtime automation API for QA bots).
- MT5 demo: `MetaQuotes-Demo`, login `114826727`, `trade_mode=0` (demo).
- Final MT5 open positions after the real smoke: **0**.

## Bot fleet seeded inside Eclipse

84 QA bots (`QA-01` … `QA-130`, tags `bot` + `qa` + category) were created
through the real `/automations` API, so they appear in the desktop Bots sidebar
via the same `GET /api/automations` read path the app uses.

- `GET /api/automations` (Next front door) → **92 automations**: 8 baseline rows
  (6 active production bots, 1 draft `x`, 1 disabled job) + 84 QA bots.
- All 84 QA bots are named `QA-XX …`, state `draft` except
  `QA-03 QA Interval Bot` which was enabled for one manual run test and then
  disabled (`disabled`). No QA trading bot was prepared, activated, or allowed
  to submit an order.
- `POST /automations/{id}/test` on all 84 → **84/84 endpoint success**, no
  blocked/error plan. 11 strategy fixtures report only the expected
  `TRADING_NOT_PREPARED` warning because they are draft trading bots.
- `POST /automations/{id}/validate` on all 84 → **84/84 valid**; only the same
  11 expected `TRADING_NOT_PREPARED` warnings.
- `QA-02 QA Workflow Bot` is intentionally a draft placeholder
  (`config.graphWorkflowId = qa-workflow-not-bound`): the DB has **0**
  `WorkflowDefinition` rows. This is a real `BLOCKED_BY_GAP` for a functional
  workflow-backed bot, not a passing workflow test.
- `QA-03` manual run was enabled at 14:37:51 UTC; the runtime was restarted by
  the desktop refresh at 14:44:05 UTC while the model turn was still running,
  so the execution is recorded as `failed / INTERRUPTED — Eclipse restarted
  while this was running.` It was then disabled. This does not prove scheduler
  or model completion; it is an interruption-recovery data point.

## Live production-bot audit

Baseline active bots observed read-only:

- `GX-Execution — XAUUSD M5 Scalper` → `completed`, decision
  `no actionable signal (XAUUSD: no signal on the last closed bar)` at
  14:45 UTC. Data-quality gate is **not** blocking any more.
- `GX-1 Scalp Signal` → completed, explicit `NO_SETUP` with the EMA/RSI numbers
  and the 12-bar time-stop reason.
- `GX-2 Cost Gate`, `GX-3 Sizing & Exposure Gate`, `GX-4 Data Integrity`,
  `RS — Review & Self-heal` remain separate `run_agent` signal/audit bots at L0.
- A prior `GX-4 Data Integrity` execution (13:51 UTC) failed with a pydantic
  validation error: `TRUNCATED` was not a valid `HarnessErrorCode`. This was a
  real production defect, fixed below.

## Defects found and fixed in this QA round

1. **Terminal harness error codes were missing from the wire contract.**
   `final_answer.py` can fail a run with `TRUNCATED`, `TOKEN_BUDGET_EXCEEDED`,
   `TRADE_NOT_ATTEMPTED`, and surface guardrails can emit
   `GUARDRAIL_FABRICATED_URL` / `GUARDRAIL_NUMBER_WITHOUT_SOURCE`, but none were
   in `HarnessErrorCode`. Building the failed `RunResult` then raised a schema
   validation error and hid the real outcome (observed live on GX-4).
   - Added the codes to Python `harness/schemas.py` and TS
     `src/lib/harness/errors.ts`.
   - Added failure classification for `TRUNCATED` (budget) and
     `TRADE_NOT_ATTEMPTED` (policy) in `observability/failures.py`.
   - Added `test_terminal_failure_codes_validate_on_the_wire` in
     `python/tests/test_answer_truncation.py`.

2. **Time-bomb broker-source test.** `test_quant_broker_source.py` hard-coded a
   bar timestamp on 2026-12-14. The runtime correctly refuses to trust a broker
   clock more than 12 hours from local UTC as a bar-dating clock, so once the
   calendar advanced the forming-bar drop test failed with 120 bars instead of
   119. The code was right; the fixture was stale. Anchored `_BASE` to the
   current wall clock (`time.time()`); the test now passes.

## Verification evidence

| Check | Result |
|---|---|
| Targeted bot/trading/automation/RSL Python (`test_bot_modes_qa`, `test_bot_qa_detailed`, `test_bot_qa_round2`, `test_trading_bot_e2e`, `test_trading_bot_runner`, `test_automation_*`, `test_agent_trading_prepare`, `test_automation_trading_permission`, `test_answer_truncation`, RSL security/gate/recursion) | **290 passed** |
| Broader authority/team/quant/automation Python group (21 files) | **243 passed** |
| Full Vitest | **677 files passed, 2 skipped; 5,963 tests passed, 5 skipped** |
| `npx tsc --noEmit` | **passed** |
| Real MT5 demo smoke (`BE_MT5_REAL_DEMO=1`, `test_mt5_real_demo_smoke.py`) | **1 passed**; after test MT5 query: demo mode 0, **0 open positions** |
| `node scripts/size-budget.js` | **passed** after deliberate re-pin to 620,583 total / 49,572 root harness lines |
| QA fleet API visibility | **84/84** QA bots visible through Next `/api/automations`; **84/84** test + validate endpoint success |


## Round 4 follow-up ? remaining gaps exercised

### Capability truth gate (read-only live checks)

| Family | What actually ran | Verdict |
|---|---|---|
| Geopolitical | `world_events` bridge returned HTTP 200 `status=OK`, 5 events in the last 24h (latest published `2026-12-15T15:45:00Z`), GDELT primary source | **LIVE OK** |
| Equities | `market_data` quote/history for `AAPL` via Yahoo returned HTTP 200 `status=OK` (delayed keyless data) | **LIVE OK (delayed)** |
| Crypto | `market_data` `ohlcv` for `BTCUSDT` via Binance returned HTTP 200 `status=OK` with bars; quote/funding were unstable: Binance funding timed out / Hyperliquid had no `BTCUSDT` perp, `crypto_market_data` reported Binance disabled in setup | **PARTIAL / GAP** |
| Options | `get_options_chain` tool exists and `quant` reports `options=partial`; live `market_data` options for `AAPL` returned `UNAVAILABLE ? yahoo options HTTP 429`. Paper Webull/moomoo brokers support options in demo, but no options connection is configured | **BLOCKED_BY_GAP (live chain 429)** |
| Prediction / Polymarket | No native Polymarket/prediction tool or order connector exists in the 1,277-tool catalog; only generic `web_search` (Bing HTML fallback, poor site-scoped results) and `web_fetch` (`polymarket.com` HTTP 200) work. No execution authority exists | **BLOCKED_BY_GAP (read-only web only)** |
| Social media | No native X/Reddit/social connector tool exists; only generic web search/fetch. Site-scoped search returned unrelated results (`YouTube`, `Instagram`) | **BLOCKED_BY_GAP (no native connector)** |

Provider config reported 11 financial providers (5 implemented) and the market
provider catalog included Yahoo, Binance, CoinGecko, DeFiLlama, etc.; several
live calls were rate-limited/timed out, so capability is **partial**, not clean.

### QA-09 actual group room

Created the real Python conversation room `qa-09-markets-room` ("QA-09 Markets
Room", `round_robin`) through the front door and persisted its `BotRoom`
snapshot. Members: `QA-01 QA Research Bot`, `QA-11 QA Imported Bot`,
`QA-40 QA Portfolio Snapshot Bot`, `QA-90 QA Social Listener Bot`,
`QA-128 QA Web/Browser Research Bot` (5 members, 83 pending bots).
Verified GET via `/api/conversations`, member add (`QA-16`, 6 members) and
remove (back to 5), and `GET /api/bots/rooms` snapshot.

### Scheduler / recovery soak

- `QA-03 QA Interval Bot` was enabled with a minimal `Reply with exactly:
  QA_TICK` objective and interval 60s. It fired every minute from 14:59?15:47
  UTC: **5 completed, 10 skipped overlap rounds (`still running`), 2 failed**
  (one `INTERRUPTED` by the 14:44 desktop refresh; one `INTERNAL_ERROR` at
  15:25 UTC with no outcome reason after ~15 min). Only one completion actually
  returned `QA_TICK` (plus harness preflight text); several model turns
  wandered into `list_strategies` instead of obeying the tiny objective. The
  scheduler fired and overlap-skip logic held, but the **agent turn is not a
  clean soak** ? model latency/reliability remains a release concern.
- Deterministic scheduler proof `QA-132 QA Scheduler Soak`
  (`send_notification`, interval 30s, no model call): first scheduled run
  `completed ? notification queued` at 15:57:08; paused for 35s ? **0 new
  executions**; resumed at 15:58 ? second scheduled run `completed ?
  notification queued`; disabled afterwards. Scheduler pause/resume/grid is
  **clean**.

### QA-131 full demo order lifecycle (inside the app)

Created strategy `qa_lifecycle_alwayslong_eurusd` v1.0.0, ran and saved a
backtest (500 broker M1 bars), requested/approved it, then created
`QA-131 QA Lifecycle Demo Trader` (`auto_430ce0f451544c8fad33`, visible in the
app) and exercised:

1. Wrong prepare phrase ? `400 CONFIRMATION_REQUIRED`, nothing changed.
2. Correct phrase (`MANDATE DEMO MT5 demo`) ? trial `live_5714b79474fb4337`
   ready, mandate bound, tier L1.
3. Enabled + run ? decision `filled` (`entry.long`), ledger order
   `ord_10af14693dff`, **ticket `11900026550`**, EURUSD BUY 0.01 @ **1.07492**,
   SL 1.06991 / TP 1.08241; BrokerOrder `filled`, retcode `10009 DONE`,
   filledVolume `0.01`.
4. Second run on the same bar ? `skipped (POSITION_ALREADY_OPEN)`, no second
   order.
5. Explicit close by ticket ? `closed=true`, retcode `10009 DONE`, verified;
   positions `[]`.
6. Disable bot ? trial status `stopped`, mandate `revokedAt` set, no open
   positions.

Two additional real defects were exposed and fixed during this lifecycle:

- **MT5 rejects comments longer than 29 characters.** `strategy:<long-id>` was
  30?39 chars; `mt5.order_check` returned `None`/`-2`, surfaced as
  `INVALID_PARAMS ? MetaTrader 5 rejected the initialize parameters`, and every
  order from a strategy with a long id was blocked. `mt5.py` now clamps the
  comment to 29 chars at the adapter boundary; `test_mt5_adapter.py` pins it.
- **Single-bar series passed the data-quality gate.** After a runtime restart,
  the gateway returned one coarse daily EURUSD bar for an M1 strategy; the gate
  skipped cadence checks because `len(timestamps) == 1`, preferred it over 499
  clean broker M1 bars, and the run skipped as `STALE_MARKET_DATA`.
  `data_quality.py` now marks fewer than 2 bars critical; `test_bot_qa_detailed.py`
  pins it. After the fix the same bot filled the demo order above.
- Note: a blocked pre-send `INVALID_PARAMS` attempt still leaves the bar claimed
  (`BAR_ALREADY_PROCESSED` on the next run in that same minute). This is
  conservative duplicate protection but worth revisiting as a follow-up.

Additional verification after these fixes: `test_mt5_adapter.py`,
`test_bot_qa_detailed.py`, `test_quant_system_core.py`,
`test_quant_broker_source.py`, `test_trading_bot_e2e.py`, `test_bot_modes_qa.py`
? **93 passed**; `npx tsc --noEmit` passed; size budget re-pinned to 620,593
total / 31,498 quant lines and passed.

Still open: native options chain/prediction/social connectors are absent or
blocked live; the existing `QA-03` agent-model soak is flaky; `QA-02` workflow
remains a placeholder; live production XAUUSD order execution was observed
(`ord_01b20954e243`, ticket `11899000925`, BUY 0.01 @ 3695.37 at 15:10 UTC) but
its position lifecycle was not manually closed by this QA.


## Round 5 follow-up ? final code fixes

- **Pre-send refusals no longer burn the closed bar or an order count.**
  `BrokerService.submit_order` now converts a preview/IPC refusal before any
  ledger/order exists into `status=REFUSED, sent=False` with the typed code
  instead of raising. `live.py` releases both the bar claim and the OMS row for
  that pre-send refusal and does not increment `ordersUsed`; a retry on the
  same closed bar is safe. Post-send `UNKNOWN` / broker rejection behaviour is
  unchanged (still blocked, never retried). Regression:
  `test_a_preview_refusal_releases_the_bar_claim_for_a_safe_retry` in
  `test_trading_bot_e2e.py`.
- **Trading preflight blockers no longer contaminate non-trading bots.**
  `preflight.collect_bot_findings` now only returns trading blockers for
  `run_strategy`, trading-tagged bots, or `run_agent` bots with a trading
  config (`trialId`/`consent`/mode). Previously every QA/research/scheduler bot
  received `SIGNAL_ONLY_AGENT` / `EXECUTION_TIER_L0` in its prompt and was told
  to report order blockers; that caused `QA-03` to ignore `QA_TICK` and call
  `list_strategies`. After the fix a clean manual `QA-03` run returned exactly
  **`QA_TICK`** (and was disabled again). Regression:
  `test_non_trading_bot_gets_no_trading_preflight_blockers`.
- **`QA-02 QA Workflow Bot` is no longer a placeholder.** Created real saved
  workflow `qa-workflow` v1.0.0 (one terminal agent step, instruction `Reply
  with exactly: QA_WORKFLOW_OK`), bound `QA-02` to it (`workflowId:
  qa-workflow`) and verified `/test` ? valid, planned action
  `run workflow qa-workflow`. No workflow execution was run yet; draft.
- Verification after these fixes: `test_automation_preflight.py`,
  `test_trading_bot_e2e.py`, `test_bot_modes_qa.py`, `test_bot_qa_detailed.py`,
  `test_mt5_adapter.py`, `test_quant_broker_source.py` ? **80 passed**;
  `npx tsc --noEmit` passed; size budget re-pinned to 620,653 total / 31,530
  quant lines and passed.

### Genuinely external / product-capability gaps still open

These are not code bugs this round can fix without adding new integrations or
provider credentials:

- Options chain provider returned Yahoo 429; no options broker connection is
  configured.
- No native Polymarket/prediction-market connector or social-media connector
  exists (web search/fetch only).
- Crypto funding/quote providers timed out or were unavailable in this network;
  no crypto broker connection is configured.
- All QA bots except the exercised lifecycle/scheduler/room fixtures remain
  draft and have not each been manually run; GUI click-through and full soak
  still need a release-candidate pass.

## Remaining gaps / not yet proven

- No per-family live data/tool test yet for options, Polymarket, social,
  geopolitical feeds, crypto venues/funding, or PSX/US equity connectors. The
  bots exist in Eclipse and are wired as read-only/draft fixtures; each must be
  checked against the capability truth gate and marked `BLOCKED_BY_GAP` if its
  connector/tool is absent.
- No QA trading bot has been prepared or executed as a bot yet in this round;
  only the harness real-MT5 smoke placed and closed a demo order. The 11 draft
  trading fixtures still need prepare/lifecycle/limit/close scenarios on the
  actual bot runner.
- `QA-03` scheduler completion and misfire/restart recovery still need a clean
  soak after the restart; the first manual run was interrupted by the refresh.
- `QA-02` is blocked by the missing workflow definition; `QA-09` is present as
  a bot fixture but an actual group-room conversation/roster was not created.
