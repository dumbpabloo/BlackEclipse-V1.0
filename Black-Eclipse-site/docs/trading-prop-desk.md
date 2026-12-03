---
title: Prop Desk - Account Baskets (design)
status: Draft
last-verified: 2026-12-02
---

# Prop Desk - Account Baskets

**Who this is for:** anyone adding multi-account execution to Eclipse, or
wondering why "trade all my prop accounts" is not just a loop over
`submit_order`.

**Status:** design only. No production code exists yet. The build order and the
acceptance tests are at the end.

## The problem

A prop-fund trader buys several evaluation or funded accounts (for example three
100K accounts at one firm) and wants one decision to reach all of them. Today
Eclipse is deliberately **one connection, one order**:

- `BrokerConnection` is the unit of arming, mode, magic, limits and mandate
  (`python/harness/trade/model.py`, `trade/store.py`).
- The only send path is `BrokerService.submit_order` for one connection
  (`python/harness/trade/service.py`), guarded by `trade/preview.py`,
  `trade/policy.py`, `trade/authorizer.py` and the money guardrails.
- The manual surfaces (Quick Trade, broker control center) act on the selected
  connection; a bot's `run_strategy` binds one `connectionId`
  (`python/harness/quant/live.py`).
- The portfolio supervisor (`trade/supervisor.py`) already sums equity, margin
  and positions across **all** connections, but it only reports/gates - it is
  not an execution target.

Doing the fan-out client-side ("call the endpoint three times") is wrong: three
approval cards, three chances to be half-mirrored, no group risk budget, and no
single ledger record. The feature must be first-class.

## Non-goals

- A basket is **not** an account, a broker, or a new source of truth. Every leg
  still reads and executes on its own broker.
- It is **not** a copy-trading relay between *users*. Everything is the same
  operator's own connections, on this machine.
- It is **not** a way to bypass per-connection gates. Live still requires each
  member to be armed; mandates still apply per leg.
- It does not invent a fill. A leg that cannot be read is `unknown`, not flat.

## Vocabulary

| Term | Meaning |
|---|---|
| **Basket** | A named, persisted set of connections plus an allocation policy. |
| **Leg** | One connection's execution of a basket order. |
| **Leader** | The connection used for the reference price/symbol when the caller does not name one. Advisory only: each leg prices itself. |
| **Allocation** | How the requested size is distributed across the legs. |
| **Basket order** | The parent record: one intent, one authorization, N leg results. |

## Data model

Both tables live on the ONE `agent-memory.db`, next to the existing broker
tables (raw `CREATE TABLE IF NOT EXISTS`, no Prisma schema change).

```sql
CREATE TABLE TradeBasket (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  connectionIds        TEXT NOT NULL,   -- JSON array, order preserved
  allocation           TEXT NOT NULL,   -- equal_volume | risk_pct | balance_weighted | multiplier
  allocationValue      REAL NOT NULL DEFAULT 1.0,
  referenceConnectionId TEXT,
  groupRiskPct         REAL NOT NULL DEFAULT 0,   -- 0 = no extra group budget (per-leg only)
  groupMarginPct       REAL NOT NULL DEFAULT 0,
  requireAllLegs       INTEGER NOT NULL DEFAULT 1,
  enabled              INTEGER NOT NULL DEFAULT 1,
  createdAt            TEXT NOT NULL,
  updatedAt            TEXT NOT NULL
);

CREATE TABLE BrokerBasketOrder (
  id           TEXT PRIMARY KEY,
  basketId     TEXT NOT NULL,
  intent       TEXT NOT NULL,   -- request as submitted (symbol/side/type/stops)
  digest       TEXT NOT NULL,   -- basket approval digest
  approvalId   TEXT,
  status       TEXT NOT NULL,   -- pending | approved | sending | sent | partial | refused | unknown
  legs         TEXT NOT NULL,   -- JSON array of per-leg results (see below)
  createdAt    TEXT NOT NULL,
  updatedAt    TEXT NOT NULL
);

-- BrokerOrder gains one nullable column, set only for basket children:
ALTER TABLE BrokerOrder ADD COLUMN basketId TEXT;
```

`TradeBasket` is a plan, not a credential store: it only references
`BrokerConnection.id`. Deleting a connection does not delete history, but the
basket refuses to preview while a referenced connection is missing (named
`BASKET_CONNECTION_MISSING`), rather than silently shrinking.

### Per-leg result shape

```jsonc
{
  "connectionId": "conn_...",
  "label": "Prop 100K #2",
  "accountEquity": 100432.10,
  "volume": 0.42,
  "margin": 231.00,
  "riskPct": 0.50,
  "side": "buy",
  "status": "sent",          // sized | refused | sent | filled | unknown | skipped
  "orderId": "bo_...",       // BrokerOrder row when sent
  "ticket": "123456789",     // broker ticket when acknowledged
  "code": null,              // named refusal when status=refused
  "reason": null
}
```

## Allocation

Selected **per basket**; the default is `equal_volume`.

| Mode | Formula | Use |
|---|---|---|
| `equal_volume` | every leg gets `volume` from the request | three identical 100K accounts; true mirroring |
| `risk_pct` | `size_position(equity=leg.equity, risk_pct=allocationValue, entry/stop from the leg's own quote, contract facts from the leg's own symbol_info)` | accounts of different sizes that should each risk the same % |
| `balance_weighted` | `totalVolume * leg.equity / sum(equity)` | proportional exposure |
| `multiplier` | `requestedVolume * allocationValue` | a fixed tilt per basket |

Rules that hold for every mode:

1. **Size is computed per leg, never copied across brokers.** Contract size,
   tick value, volume min/max/step, stops level and quote all come from that
   leg's adapter (`trade/sizing.py`, `trade/symbols.py`). Two brokers quoting
   the "same" symbol with different contracts will get different lots.
2. **Never round up.** `size_position` floors to the venue step; a leg below the
   minimum is `refused` with `VOLUME_BELOW_MIN`, not silently raised.
3. **The request is the budget, not the sum.** `equal_volume` and `multiplier`
   treat `volume` as the per-leg size; `risk_pct` and `balance_weighted` treat it
   as a per-leg share. The preview always shows the resulting per-leg number so
   the operator sees the multiplication before approving.
4. **A leg with no readable account or quote is `unmeasured`**, and the basket
   refuses (default) rather than sizing blind.

## Execution flow

```
basket_preview
  for each leg (sequential, read-only):
    resolve connection + mode + adapter
    read account, quote, symbol info
    size volume per allocation
    run the existing preview pipeline (policy + risk + guardrails, no approval row)
  aggregate: group risk, group margin, refuses, warnings
  if allowed and record_approval:
    create ONE trade_basket approval whose digest covers all leg digests

basket_submit(approvalId | mandateId)
  verify + consume the ONE basket approval (single use)
  snapshot leg list + sized intents into BrokerBasketOrder
  for each leg (sequential, deterministic order):
    re-run the per-connection gates that must be current
      (mode, arming, daily-loss brake, money guardrails, mandate)
    call the SAME single-send core used by submit_order
    record BrokerOrder(basketId=...)
    on refusal: mark refused and continue a partial only when allowed
    on ambiguous send: mark unknown and STOP (never retry)
  finalise parent status
```

### Why sequential

Deterministic ledger order, a single place to stop on an ambiguous send, and no
risk that two venue calls race each other's account snapshot. Latency is
acceptable for 2-5 prop accounts; a fan-out of dozens would need a queue, which
this design deliberately does not add yet.

### Authorization

- **Demo, manual:** one `trade_basket` approval, single-use, TTL unchanged (300 s).
  Its digest is `sha256` over the sorted `(connectionId, leg digest)` pairs plus
  the basket id, so editing any leg invalidates it.
- **Live, manual:** the same basket approval **plus** every member connection
  already armed. Arm is per connection; a basket-level "Arm all" button fans out
  the existing `arm_connection` calls and reports each leg.
- **Unattended bots:** a basket mandate is scoped per connection (the existing
  demo mandate), and the bot must hold a mandate for **every** leg. The agent
  cannot create/revoke mandates or arm live, exactly as today.
- Money guardrails run per leg (each is a real money intent) **and** once at the
  basket level for the aggregate notional, so a 3x fan-out cannot slip under a
  limit that only counts one leg.

### All-or-nothing vs partial

`requireAllLegs` defaults to `true`:

- Preview: if any leg is unsized or refused, the basket is `REFUSED` and nothing
  is sent. This is what keeps accounts mirrored.
- Submit: a leg refusal after the approval (e.g. a spread widened) stops the
  remaining **entries**, and the result is `partial`. The platforms already-open
  legs are reported; Eclipse never closes them automatically.
- `requireAllLegs=false` is the explicit "send what you can" mode, and the UI
  says so before approval.

### Failure semantics

| Situation | Result | Retry? |
|---|---|---|
| Leg cannot read account/quote | `unmeasured`, basket refused (all-or-nothing) | after fixing, re-preview |
| Leg size below venue minimum | `refused: VOLUME_BELOW_MIN` | operator raises size |
| Leg policy/risk/guardrail refusal | `refused: <existing code>` | no auto-retry |
| Venue returns an error before send | `refused` | re-preview |
| Send result ambiguous (timeout, no ack) | `unknown` | **never** auto-retry; reconcile first |
| Later leg fails after earlier legs sent | parent `partial` | only unsent legs may be retried, with a fresh preview |
| Approval expired/used | `APPROVAL_USED` | re-preview |

## Group risk

The single most important addition beyond "loop over connections": **the same
trade on three accounts is three times the exposure.** A basket therefore has:

- `groupRiskPct` - aggregate open risk of the basket (sum of leg risk) as a % of
  the basket's combined equity. `0` means "per-leg limits only".
- `groupMarginPct` - aggregate margin as a % of combined equity.
- The existing portfolio supervisor is consulted at preview: if the whole book
  is already `block` (day/week loss, margin, position count), the basket is
  refused even if each leg would pass.

Per-firm daily-loss rules stay per connection (`config.risk`,
`config.supervisor`); the group budget is an additional ceiling, never a
replacement. It can only narrow.

### Mirroring and drift

Because legs can refuse or fill differently, the baskets page reports a **drift
check**: for each symbol, are all legs on the same side with non-zero exposure?
Drift is reported, never auto-corrected. A prop trader uses it to decide whether
to flatten one account.

## Surfaces

### Manual

- **Order ticket** (Quick Trade + broker control center): an **Accounts** picker
  listing saved baskets and the connections inside them. Choosing a basket swaps
  the single size field for the per-leg preview table.
- Preview table columns: account, equity, volume, margin, risk %, status/reason.
  The confirm button says how many accounts and the aggregate risk.
- One approval card in chat, listing every leg, so a chat-originated manual trade
  approves the basket as a unit.
- **Basket arm / basket kill** in the broker control center: fans out the
  existing per-connection arm and kill-switch routes and shows per-leg outcomes.
  Kill cancels working orders on each leg; it does not close positions (matching
  today's semantics). A separate "close all on every leg" action is Phase D.

### Agentic

- Tools: `basket_list`, `basket_preview`, `basket_submit`.
  - `basket_preview` is read-only and safe.
  - `basket_submit` is the ONE new effectful tool. Like `order_submit`, it runs
    only against **demo** connections and requires a mandate per leg; it cannot
    arm live, create/revoke mandates, cancel, or close.
  - A live basket order is operator-only (route + approval), never an agent tool.
- Bots: `run_strategy` config accepts `basketId` **or** `connectionId`, not both.
  The runner sizes and sends each leg through the same service; the bot's
  decision record carries the parent basket order id.
- Graph Studio: `trading.basket_order` node, paper-mode only under the existing
  grant/mandate rules, with a `basket` input and one `results` output.

### API (front door + routes)

```
GET    /trading/baskets
POST   /trading/baskets
PATCH  /trading/baskets/{id}
DELETE /trading/baskets/{id}
POST   /trading/baskets/{id}/arm
POST   /trading/baskets/{id}/kill
POST   /trading/baskets/{id}/preview
POST   /trading/baskets/{id}/submit
GET    /trading/baskets/{id}/orders
GET    /trading/basket-orders/{id}
GET    /trading/baskets/{id}/drift
```

All operator-gated exactly like `/trading/*`; the allowlist in
`src/lib/harness/trading-routes.ts` gains the read routes and the
preview/submit/arm/kill paths. There is still **no** bare "send any order" route.

## Journal and ledger

- Every leg is already a normal `BrokerOrder`/`BrokerFill`, so reconciliation and
  broker-to-journal sync keep working unchanged.
- `basketId` on `BrokerOrder` lets the ledger group a fan-out and lets the
  journal projection tag the trades. Aggregate basket P&L is a read over legs,
  not a second accounting system.

## Legal and honest boundaries

- Many prop firms **prohibit copy trading or running the same strategy across
  multiple accounts**. Eclipse surfaces a persistent, non-dismissable note on the
  basket editor ("check your firm's rules; this is an operator-declared
  configuration") and records basket creation/arming in the broker event log. It
  does not claim compliance on the user's behalf.
- No simulated fills, no implied mirror: a leg that did not report is `unknown`.
- A basket order is a real set of broker round-trips; it is not atomic at the
  venue level. "All-or-nothing" is an Eclipse policy at preview, not a broker
  guarantee.

## Test plan

**Pure**
- allocation math for all four modes; flooring; below-minimum refusal; different
  contract sizes produce different lots from the same request.
- basket digest stability (leg order independent) and invalidation on any change.

**Store**
- create/update/delete basket; missing-connection refusal; `BrokerOrder.basketId`
  migration is additive and idempotent.

**Service**
- preview creates exactly one approval and zero order rows.
- submit consumes the approval once; a second submit is `APPROVAL_USED`.
- all-or-nothing: one refused leg sends nothing.
- partial mode: earlier legs sent, later refusal marks `partial`.
- ambiguous send marks `unknown` and stops; no retry.
- live basket refuses when any member is unarmed.
- group risk budget narrows and can refuse an otherwise valid basket.
- supervisor `block` refuses the basket.

**API / front door**
- operator gating and allowlist; no bare send; per-leg errors preserved.

**UI**
- picker renders one row per leg; confirm is disabled while any leg is refused in
  all-or-nothing mode; arm/kill show per-leg outcomes.

## Build order

| Phase | Scope | Exit |
|---|---|---|
| **A** | Store + allocation + preview + one-approval fan-out submit + ledger + tests (demo only) | pure/store/service tests green; no UI |
| **B** | Manual UI: account picker, per-leg preview, chat approval card, basket arm/kill | a 3-account demo fan-out end to end |
| **C** | Agentic: basket tools, `run_strategy` basket binding, `trading.basket_order` graph node | demo bot sends one basket |
| **D** | Group budgets hardening, drift report, aggregate P&L, live basket arm, panic close-all | operator sign-off |

## Open questions

1. Should `balance_weighted` rebalance on every order or snapshot weights at
   basket creation? (Proposed: per-order, always from live equity.)
2. Should a basket allow more than one connection of the same broker account?
   (Proposed: yes, but the preview warns on duplicate account ids.)
3. Does a basket-level kill also flatten, or only cancel working orders? (Proposed:
   cancel only, matching today; flatten is a separate confirm.)
