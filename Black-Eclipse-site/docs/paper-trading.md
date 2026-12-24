---
title: Forward Paper Trading & Shadow Strategies
status: Current
last-verified: 2026-12-23
---

# Forward Paper Trading & Shadow Strategies

**Who this is for:** anyone working on paper orders, the forward paper ledger,
Graph Studio paper accounts, or comparing a rule-based shadow strategy against
the journal.

## One paper truth

`python/harness/paper/` is the single forward paper ledger. It stores SQLite
tables on the harness database (`agent-memory.db`; override with
`PAPER_DB_PATH`) and is **simulation only** — it imports no broker adapter and
makes no network call.

`python/harness/graph_runtime/paper_store.py` is now a compatibility adapter:
`PaperAccountStore` keeps its old `snapshot`/`apply_fill`/guard surface for
Graph Studio nodes, but writes through `PaperLedger`. Old
`GraphPaperAccount`/`GraphPaperFill` rows are replayed once by
`paper/legacy.py` (idempotent: an account already in the new ledger is skipped)
and are never written again.

## Accounting rules

- Orders support market/limit/stop and idempotency keys.
- A fill uses only a caller-supplied price; a missing price leaves the order
  **pending** rather than inventing one.
- Cash, average cost and realised P&L use `Decimal`; persisted as rounded REAL.
- `mark()` refuses to value a book when any open position has no supplied
  price; `reconcile()` rebuilds the book from fills and reports differences.
- Account bindings freeze the strategy id/version/hash/config/dataset hashes;
  re-binding a changed hash conflicts (`BINDING_CONFLICT`) instead of silently
  reusing forward history.

## Agent tools & routes

Simulation-only tools registered by `paper/bootstrap.py`:
`paper_account`, `paper_order`, `paper_settle`, `paper_compare`, `paper_export`,
plus `shadow_learn`, `shadow_replay`, `shadow_compare`.

Operator-gated HTTP routes live in `python/harness/routers/paper.py` under
`/paper/*` (proxied at `/api/paper/*` through `rust/route-parity.json`).
UI: `components/screens/strategy-studio/forward-paper-panel.tsx` inside
Strategy Studio → Deploy & Live.

## Shadow / personal strategy

`paper/shadow.py` treats LLM-proposed rules as **data**, validated against a
narrow schema (`symbols`, `sessions`, `setups`, `directions`, `riskPct`,
`stopPct`, `targetR`, `entry` price-field conditions). Nothing is executed as
code. Replay is a deterministic filter over journal trades with included/
excluded counts and explicit assumptions (e.g. missing entry timing). Compare
reports excluded P&L per dimension and lists every missing journal/paper mark in
`unresolved` rather than estimating one. A shadow paper account binds to the
rule hash (`shadow:<hash>`), so changing rules requires a new binding.
