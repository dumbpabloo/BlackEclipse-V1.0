---
title: Trading Team — the monitor → strategy → risk → manager loop
status: Current
last-verified: 2026-12-03
---

# Trading Team

**Who this is for:** anyone asking "how do several bots co-operate to improve a
trading strategy without over-fitting to noise?" or changing the bundled
`trading_firm` desk, the health verdict engine, or the strategy-change gate.

The trading team is **not a new runtime**. It composes the existing desk
(`run_team`), trading runner, strategy store and risk layer. The one new brain is
a deterministic health/verdict engine, because a language model must not decide
whether a strategy is broken.

## The one rule: KEEP is the default

The team's job is to **prove a problem exists**, not to keep finding one. A thin
sample, a healthy strategy, a losing regime, a stale feed or a slippage spike all
resolve to "do not rewrite the strategy". Only a sample-adequate, statistically
degraded edge may produce a strategy-change proposal.

```
closed trade / daily close
        │
        ▼
[Monitor] trading_team_review (deterministic)
  ├─ < min trades/days ───────────► INCONCLUSIVE  → KEEP
  ├─ within baseline ─────────────► HEALTHY       → KEEP
  ├─ mild drift ──────────────────► WATCH         → KEEP
  ├─ wrong regime, edge intact ───► REGIME_OUT    → REDUCE
  ├─ slippage/feed/data fault ────► BROKEN_OPS    → PAUSE_REPAIR
  └─ edge decayed + enough data ──► DEGRADED      → PROPOSE_CHANGE
                                          │
                                          ▼
[Desk] observe → diagnose → strategy_review → risk_review → audit → decision
                                          │
                                          ▼
[Trader] shadow → demo trial → operator-only live promotion
```

## Roles → platform objects

| Role | Where it lives | Owns | May write |
|---|---|---|---|
| **Monitor** | always-on bot / `observe` + `diagnose` stages | metrics, verdict, inefficiency owner | nothing (read-only) |
| **Strategy** | `strategy_review` stage | one bounded candidate + acceptance checks | a proposal, never an applied change |
| **Risk Manager** | `risk_review` stage + `trade/authority.py` | sizing, caps, veto, pause | risk verdict / tighten authority |
| **Auditor** | `audit` stage (`review: true`) | independent verification | verdict only |
| **Manager** | `decision` stage (lead) | keep / reduce / pause / approve candidate | decision + approval request; a **SHADOW** bind via `trading_team_apply_candidate` (operator-approved) |
| **Trader** | a `run_strategy` bot | execution under a mandate | orders (the only order path) |

A desk proposes; a trading bot executes. `order_submit` is refused in every desk
member at create time (`_validate_team_action`), so a team can never become a
second order path.

## How it relates to trade_learning and RSL (no second loop)

Three layers answer three different questions; they are not interchangeable:

| Question | Layer | Changes |
|---|---|---|
| Did this trade follow the plan? (no stop, oversized, moved stop, revenge) | `python/harness/trade_learning/` deterministic detectors | an append-only **playbook envelope**, tighten-only |
| Is the strategy's live edge still the approved edge? | `python/harness/trading_team/health.py` | a **bounded strategy-change proposal** (never an applied change) |
| Should the harness/skill itself change? | `python/harness/self_improvement/` **RSL** | an inert candidate → evaluated → operator-landed |

So **SIM** here is the existing simulation/validation machinery (walk-forward
replay, Monte Carlo, robustness, shadow trial) and **RSL** is the existing
recursive self-improvement pipeline for code/skills. The trading-team engine does
not count recurrence, does not store lessons and does not land code; it is the
strategy-version health gate that decides whether the loop should even ask a
strategy question.

## Health verdicts

| Verdict | Meaning | Action |
|---|---|---|
| `INCONCLUSIVE` | sample below the policy floor, or missing baseline | KEEP |
| `HEALTHY` | live expectancy within the baseline band | KEEP |
| `WATCH` | drift below the watch line, above the degraded line | KEEP |
| `REGIME_OUT` | overall edge intact, the current regime is not | REDUCE |
| `BROKEN_OPS` | data, fill, slippage or cost fault | PAUSE_REPAIR |
| `DEGRADED` | statistically meaningful edge decay | PROPOSE_CHANGE |

The inefficiency owner is explicit (`EDGE_DECAY`, `EXECUTION_DRAG`,
`RISK_SIZING`, `REGIME_MISMATCH`, `DATA_QUALITY`, `SAMPLE_NOISE`, `NONE`) so a
bad fill is never misdiagnosed as a bad strategy.

## Default policy

`TradingTeamPolicy` (overridable per call, but the default is the one the team
agreed to):

- `minTrades = 30`, `minDays = 30` — below either floor the verdict is
  `INCONCLUSIVE`.
- `degradedExpectancyRatio = 0.60` — live average R at or below 60% of the
  approved baseline is degraded.
- `watchExpectancyRatio = 0.85` — below this (but above degraded) is WATCH.
- `zThreshold = 1.65`, `degradedWinRateDelta = 0.10` — a second, statistical path
  to DEGRADED.
- `maxSlippageMultiple = 2.0`, `maxCostShare = 0.35` — execution faults pause
  before any strategy judgement.
- `maxChangesPerWindow = 1` per `changeWindowDays = 30`, plus `cooldownDays = 14`
  — the change budget prevents churn.
- `minOutOfSampleGainR = 0.02` — a candidate must earn its place out of sample.

## Data contract

`trading_team_review` takes:

- **outcomes**: closed trades with `tradeId`, `botId`, `strategyId`,
  `strategyVersion`, `entryTs`, `exitTs`, `realizedPnl`, `rMultiple`, `fees`,
  `slippage`, `regime`, `mode`, `decisionId`.
- **baseline**: the approved backtest expectation — `expectedAvgR`,
  `expectedWinRate`, `expectedStdR`, `expectedSlippage`,
  `expectedAvgRByRegime`, `outOfSample`, `source`.
- **policy**: optional threshold overrides.
- **lastChangeAt / changesInWindow**: the change-budget state.

`trading_team_journal_review` does the same in one call for the user's Journal:
it reads `/api/journal/trades`, keeps closed trades with a recorded
`rMultiple` for the named strategy, maps them with `outcomes_from_journal`, and
returns the same `{ report, proposal, action, reason, source }`. Missing R is
skipped, never coerced to zero.

`trading_team_broker_review` does it for broker-executed trades: it reads the
connection's `BrokerFill` ledger, folds entries/exits per position, joins the
entry order for `automationId` + stop, and returns the same report with
`source.kind = "broker"`.

It returns `{ report, proposal, action, reason }`. A proposal is `null` for every
verdict except DEGRADED, and even then the budget/cooldown can refuse it. When a
proposal exists it carries an explicit `apply` recipe: create a new immutable
version → walk-forward/Monte-Carlo/robustness → approve → bind a **shadow** bot →
judge the shadow trail → only an operator promotes to demo/live. There is no
automatic live write.

## Running it

The bundled preset is data, validated at load time:

```bash
GET  /team/presets/library
GET  /team/presets/library/trading_firm
POST /team/presets/library/trading_firm/run
     { "variables": { "strategy": "ema", "period": "90 days" } }

# Create a SAVED, schedulable desk (state active, MANUAL trigger) from the preset:
POST /team/presets/library/trading_firm/desk
     { "variables": { "strategy": "ema", "period": "90 days" },
       "name": "My Trading Firm" }
```

The `/desk` route mirrors the Bots **New desk** payload (`action.type =
run_team`, `config.team`, tags `bot`/`desk`), so the result appears in Bots and
can be scheduled there. The same definition can be authored in the builder
(roles are stages; dependencies are the loop). The preset is the reference cast,
not a special runtime.

## The Trading Team starter pack

The Bots workspace also ships a one-click **Trading Team** pack
(`src/lib/bots/trading-team-pack.ts`, surfaced as **Add trading team** in the
Bots overview and **Add trading bot team** in the Bots sidebar menu). It seeds
nine real `run_agent` automations plus the shared `Trading Team` group room:

| Seat | Trigger | Owns |
|---|---|---|
| **Setup Scout** | cron weekdays 08:30 | scans watchlist / liquid leaders for ranked setups |
| **Research Analyst** | event: Setup Scout completed | verifies thesis with fundamentals, news and catalysts |
| **Risk Manager** | event: Research Analyst completed | APPROVE/VETO against exposure, drawdown and limits; states risk budget |
| **Position Sizer** | event: Risk Manager completed | units = risk amount ÷ \|entry − stop\|, R:R, max loss, margin |
| **Execution Coordinator** | event: Position Sizer completed | only seat that calls `order_preview`; never calls `order_submit` |
| **Profit Manager** | cron weekdays 09/11/13/15 | open-position P&L, stops, targets, partial-exit/trail previews |
| **Performance Auditor** | cron weekdays 17:30 | journal + health verdict + plan/execution mistakes |
| **RSL Improvement Engineer** | cron Fridays 18:00 | one bounded improvement (strategy candidate / skill / process), never applied |
| **Daily Digest** | cron weekdays 18:00 | end-of-day summary with run ids and UNAVAILABLE for missing sections |

Seeding is idempotent by bot name (it reads the server list first) and wires
each event filter to the real upstream `automationId`; re-running repairs the
room membership instead of duplicating seats. Each bot reads the upstream
bot's latest recorded run (`bot_list` → `bot_history` → `bot_inspect_run`), so
the hand-offs are recorded steps, not injected prose. The room is a normal
group chat; the bots are normal automations the operator can pause, edit or
delete. Tests: `src/lib/bots/trading-team-pack.test.ts`.

## The apply path (supervised, shadow-only)

The team does not edit a strategy in place. A change is a new immutable version,
and the bind is a separate, gated step:

```
POST /automations/{bot}/trading/candidate
  { "updates": { ...spec patch... }, "bump": "minor" }
  → a new validated version (NOT approved, NOT bound)

run the backtest gate (Strategy Studio or run_backtest, save=true)
  → a completed `backtest` experiment for that version

approve the version (Strategy Studio or the approval route)
  → `is_approved(strategyId, version) == true`

POST /automations/{bot}/trading/apply-candidate
  { "strategyId": "...", "candidateVersion": "...",
    "confirmation": "APPLY SHADOW <strategyId> <version>" }
  → binds the config (mode=shadow, clears broker/trial/consent), bumps the bot
    version, creates a fresh SHADOW trial pinned to that version, and attaches
    the trial id without a second bump
```

Refusals are explicit: `BACKTEST_REQUIRED`, `APPROVAL_REQUIRED`,
`RESEARCH_REQUIRED`, `CONFIRMATION_REQUIRED`, `SHADOW_ONLY`, `CANDIDATE_INVALID`,
`ALREADY_BOUND`.
Demo/live is **not** reachable through this path; that remains the existing
`prepare` flow with its typed phrase, tier and armed connection.

The agent tool `trading_team_apply_candidate` runs the same function behind a
single-use operator approval (`kind=trading_strategy_apply`). It also sets
`require_research=True`, so the team path additionally requires completed
`walk_forward`, `monte_carlo` and `robustness` experiments for the candidate
(`RESEARCH_REQUIRED` otherwise). The operator route can opt in with
`"requireResearch": true`. With no approval channel the tool refuses and changes
nothing. The previous versions remain stored, so a rollback is a re-bind, never a
destructive edit.

### Broker-trade attribution

`trading_team_broker_review` reads `BrokerFill` deals, groups them by
`positionTicket`, joins the entry `BrokerOrder` (which already carries
`automationId` and the intended stop), and folds them into one outcome:

- realized P&L = `profit + swap - commission` across the position;
- R only when the entry order recorded a stop;
- a position whose entry order belongs to another bot is skipped, never
  attributed by guesswork;
- a missing stop leaves `rMultiple = None`, so the health engine returns
  `BROKEN_OPS / DATA_QUALITY` instead of inventing a judgement.

## What is deliberately not built yet

- **No automatic walk-forward/Monte-Carlo/robustness execution.** The apply gate
  *checks* those completed experiments (and the team path requires all three);
  it does not run them. The suite is launched from Strategy Studio, then the
  gate accepts or refuses the candidate.
- **No automatic demo/live promotion.** The apply path is shadow-only by
  construction; demo/live keeps the existing prepare + typed phrase + tier +
  armed-connection flow.
- **No free-running reinforcement learner on the live account.** The loop is
  evidence-gated and deterministic; a learned playbook can be added later, but it
  must stay versioned, reviewed and operator-approvable.

## Files

| Concern | File |
|---|---|
| Verdict + metrics + change gate | `python/harness/trading_team/health.py` |
| Agent tools (`review`, `policy`, `journal_review`, `broker_review`, `apply_candidate`) | `python/harness/trading_team/tools.py` |
| Journal rows → outcomes mapper | `python/harness/trading_team/health.py` (`outcomes_from_journal`) |
| Broker fills → outcomes mapper | `python/harness/trading_team/attribution.py` |
| Candidate + gate + shadow bind | `python/harness/trading_team/apply.py` |
| Operator routes | `python/harness/routers/bot_trading.py` (`/trading/candidate`, `/trading/apply-candidate`) |
| Bundled desk definition | `python/harness/team/presets/trading_firm.yaml` |
| Preset load/render/validate | `python/harness/team/preset_library.py` |
| Preset library routes | `python/harness/routers/team.py` |
| Team runtime (graph, review, repair) | `python/harness/team/` |
| Tests | `python/tests/test_trading_team.py`, `python/tests/test_team_presets.py` |

Read with: `docs/harness/bot-team-orchestration.md` (the team runtime),
`docs/harness/desks-plan.md` (the desk object), `docs/bot-mode.md`
(the trading runner and authority), `docs/strategy-studio.md` (immutable versions
and the research gate).
