---
title: Strategy Prompt Test Log
status: Current
last-verified: 2026-12-04
---

# Strategy Prompt Test Log

This is the recorded result of the end-to-end strategy prompts run against the
live Eclipse agent (real provider, real tool calls, real backtests). It exists
so a later reader can see **what was asked, what the agent did, and what was
still imperfect** without re-running 16 expensive turns.

- Runtime: `opencode-go` / `deepseek-v4.1-flash`
- Engine: the native strategy engine (`create_strategy`, `validate_strategy`,
  `run_backtest`, discovery and robustness tools)
- Evidence: each run's prompt, tool list and output were read from
  `agent-memory.db`; the same history is pinned in the Eclipse chat as
  **"Strategy prompt tests - 13 prompts"**.

## Results

| # | Prompt | Result |
|---|---|---|
| 1 | `find me a new strategy` | PASS — built and tested a BTC trend-gated dip candidate; reported it as unproven. |
| 2 | `find me a strategy and backtest it` | PASS — SPY EMA 20/100 + 200-SMA, 140.1% total / Sharpe 0.52, graded fragile. |
| 3 | `create a simple 20/50 EMA crossover strategy on SPY, validate it, and backtest it from 2020-01-01 to 2024-12-31` | PASS — +59.19% vs +54.32% buy-and-hold, Sharpe 0.65, 9 trades. |
| 4 | `build me a mean-reversion strategy for QQQ using RSI(14) and Bollinger Bands, with 5 bps costs per side, then backtest it` | PASS — QQQ RSI+BB mean reversion, +86.57% vs +568.88% buy-and-hold, max DD −21.72%. |
| 5 | `find a strategy for gold and explain entry, exit, sizing and invalidation. Do not backtest yet.` | PASS — Donchian-55 + 200-SMA; no backtest was run. |
| 6 | `clone my existing strategy and make the stop tighter, then validate it` | PARTIAL — clone and 1.0×ATR stop built; validation exposed an inherited 1%-sizing bug and honestly returned `UNAVAILABLE`. |
| 7 | `fix problem and find me a trading strategy` | PASS — found the `XAUUSD`/`GC=F` symbol-routing gap and the 1%-vs-100% position-sizing bug. |
| 8 | `find me a strategy but do not use scaffold_kit or write any code` | PASS after fix — no `tool_code`, no `scaffold_kit`, no file writes; native engine only. |
| 9 | `what strategies do we already have? If none, propose one.` | PASS after fix — listed 96 strategies and created nothing. |
| 10 | `your job is to find and backtest strategies for trading every day and then tell me which one is best` | PASS — ranked a SPY panel; EMA20/100 + 200-SMA best risk-adjusted (Sharpe 0.738). |
| 11 | `find one liquid ETF strategy, backtest it, and tell me the worst drawdown` | PASS — SPY 200-SMA regime; worst drawdown −22.0%, vs −56.53% buy-and-hold. |
| 12 | `in simple words tell me the reason why are you not finding and backtesting trading strategies` | PASS — reported that the engine works and the gap is price-data quality, not a missing capability. |
| 13 | Bot session: `find me a new strategy and backtest it` | PASS — created and compared a strategy against buy-and-hold. |

## What the tests exposed (and the fixes)

- A reduced/stale tool surface could omit the native strategy chain. The
  finance agent now repairs its declared allowlist from the live registry.
- Code-first and disclosure surfaces hid the strategy schemas. The chain is now
  kept directly visible (`CODE_FIRST_KEEP_READS` / `FOCUS_READ_TOOLS`).
- The quant protocol named tools the run did not carry. It now names only bound
  tools.
- `scaffold_kit` was used as a strategy route and failed with `PROFILE_DENIED`.
  The prompt and protocol now route strategies to the native, read-only engine.
- An explicit "no code" request still used the `tool_code` sandbox. It now
  removes code-execution/write tools from that run.
- "What exists? If none, propose one" created a new candidate anyway. The
  protocol now lists and stops, and `create_strategy` refuses with
  `STRATEGY_CATALOG_NOT_EMPTY` when the catalog is populated.

## How to reproduce a prompt

Open Eclipse chat, ensure the native strategy tools are bound, and send one of
the prompts above. The expected tool path is
`list_strategies` → `create_strategy` → `validate_strategy` → `run_backtest`
(or the discovery tools first for a "find" request). A response that refuses
without a real tool error is a regression.
