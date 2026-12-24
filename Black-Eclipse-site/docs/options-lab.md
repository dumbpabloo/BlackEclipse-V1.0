---
title: Options Lab
status: Current
last-verified: 2026-12-23
---

# Options Lab

**Who this is for:** anyone changing saved option strategies, payoff/Greeks
analytics, the volatility surface view, or the Options Lab UI panel.

## Layout

- `python/harness/options_lab/analytics.py` — deterministic analytics built on
  `quant.options` and `quant.vol_surface`; all numbers computed in Python.
- `python/harness/options_lab/store.py` — SQLite CRUD for saved multi-leg
  strategies on `agent-memory.db` (`OPTIONS_LAB_DB_PATH` override).
- `python/harness/options_lab/bootstrap.py` — attaches the store to
  `service.options_lab`.
- `python/harness/routers/options.py` — operator-gated `/options/*` routes.
- `src/lib/harness/clients/options-browser.ts` — browser fetch client.
- `src/components/screens/strategy-studio/options-lab-panel.tsx` — Strategy
  Studio → **Options Lab** tab.

## Invariants

- Legs are validated and normalised (call/put, side, positive strike, non-negative
  premium); unknown values are refused with `OptionsLabError`.
- Payoff/breakeven/Greeks come from supplied inputs; labels distinguish observed
  quotes from model/computed values.
- The IV surface only interpolates **inside** the observed strike range. A grid
  point outside observed strikes is refused, never extrapolated.
- `/options/chain` goes through the existing market gateway; provider failure or
  absence is an explicit `503 OPTIONS_CHAIN_UNAVAILABLE`, never fabricated data.
- Export supports JSON and CSV.

## Routes (`/api/options/*` via route parity)

`GET /options/capabilities`, `GET /options/chain`,
`GET|POST /options/strategies`, `GET|PUT|DELETE /options/strategies/{id}`,
`POST /options/strategies/{id}/analyze`, `POST /options/payoff-grid`,
`POST /options/compare`, `POST /options/surface`,
`GET /options/strategies/{id}/export`.
