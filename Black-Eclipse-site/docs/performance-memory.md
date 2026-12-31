---
title: Memory & Lightweight Runtime
status: Current
last-verified: 2026-12-31
---

# Memory & Lightweight Runtime

**Who this is for:** a developer changing caches, background work, the SPA shell
or desktop process configuration who needs to know the memory invariants.

The goal is a light desktop app without removing features: every capability stays
reachable, heavy work is deferred until needed, and caches are hard-bounded.

## Invariants

- **Every long-lived cache has a hard cap.** New caches need a size/byte bound
  and an eviction rule; TTL-on-read alone is not a bound (entries that are never
  re-read would stay resident).
- **Long-lived stores may cache raw `_db` connections.** The harness
  `ThreadLocalConnections` pool therefore bounds the page cache per connection
  (`HARNESS_SQLITE_CACHE_KB`, default 2000 KB), uses `temp_store = FILE`, and
  reconnects through a close-generation guard; it does not auto-close
  connections still reachable by cached raw references until shutdown.
- **Hidden keep-alive tabs must not keep work running.** The SPA keeps at most
  two screens mounted (chat + the active screen); GPU/WebGL/editor-heavy tabs
  also unmount 15 s after being left; every interval, SSE/WebSocket and
  animation loop checks `active`/visibility.
- **Heavy optional libraries are imported on first use.** Startup must not pay
  for OCR, presentation export or other subsystem libraries that the session
  never touches.
- **Tests are memory-bounded.** Python pytest fan-out auto-caps at 2 workers
  (`BE_TEST_WORKERS=N` overrides, `--serial` forces one); Vitest defaults to 2
  local forks (`BE_VITEST_WORKERS=N` overrides, CI stays at 1).

## Implemented safeguards

| Area | Safeguard |
| --- | --- |
| SQLite pool | `python/harness/sqlite_pool.py` - per-thread connections, 2 MB page cache (`HARNESS_SQLITE_CACHE_KB`), `temp_store = FILE`, close-generation reconnect guard; connections closed at shutdown (no dead-thread auto-close because stores cache raw `_db` refs) |
| Heavy workers | `python/harness/heavy_worker.py` — idle-timed (180 s default, `HARNESS_HEAVY_WORKER_IDLE_S`) persistent subprocess pool over a length-prefixed pickle protocol. Groups: `charts` (PNG/interaction render + Plotly figure), `quant` (backtest), `ml` (training without cancel/progress callbacks), `documents` (docx/xlsx/pptx authoring). Native heavy libraries leave the agent process. Disable with `HARNESS_HEAVY_WORKER=0` |
| MCP lazy init | `harness/mcp/__init__.py` is a lazy facade and `harness/mcp_lazy.py` builds `MCPManager` on first real use; `start_mcp` skips when no MCP server config exists and `/health` uses `mcp_summary()` without importing the MCP SDK |
| `be-server` HTTP | route-local `reqwest::Client::new()` calls (79 sites) use the shared cached client; `safe_http` shares clients per timeout profile |
| Python lazy startup | `deps.service` is a lazy proxy (no `AgenticService` at import); `main.py` delegates routing to `routes.py` (eager core groups, deferred groups imported on first matching request segment or when OpenAPI is generated); `graph.execute_run` loads on first run; code-index + search warmers run 20 s after boot (`HARNESS_WARM_DELAY_SECONDS`). |
| Python caches | `market/research_tools.py` (16), `chart_tools/python_runner.py` (16), `bridge.py` (8), `vision/cache.py` (128), `retrieval/cache.py` (128), `retrieval/alexandria.py` (64), `market/gateway.py` (512), `response_tools.py` (32), `eclipse_memory/normalize.py` (4096) |
| Lazy imports | OCR engine + winsdk probe lazy (`computer/manager.py`, `computer/ocr/windows.py`); python-pptx loaded only by the export call (`presentations/export_pptx.py`) |
| SPA shell | Bounded keep-alive hook (`src/lib/desktop/use-keep-alive-tabs.ts`): chat + 1 screen, heavy/canvas tabs unmount 15 s after leaving; hidden `ChartsScreen` drops orderflow SSE/WebSocket; hidden `MarketBubbles` stops its RAF loop; hidden `InvestorEyeScreen` pauses its clock/orbit timers; `AuroraGlow` unmounts its WebGL context while hidden/minimized |
| SPA caches | `DataSubscriptionManager` bars (16), chart figure fetch caches (24/16/16), sparkline cache (64), quote cache (32) |
| SPA charts | `src/lib/chart/echarts.ts` registers only used charts/components/renderer on `echarts/core`; the shared ECharts chunk dropped 1,137.7 KB → 948.9 KB raw (382.8 → 317.9 KB gzip) |
| `be-server` summary | `live_quote` (256), `market_series` PSX quotes (256), `stock_filings` PSX/cache (256), `econ_filings` feed/search (64), `econ_calendar` official cache (128), `stock_verification` (256), `updates` status (32), `crypto_alt_data` (64) |
| WebView2 | `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` caps the JS heap at 256 MB with `--optimize-for-size`, limits renderers to 1, disables background bfcache/translate/media features and caps the disk cache; minimized/keep-warm calls `SetMemoryUsageTargetLevel(LOW)` + `ICoreWebView2_3::TrySuspend` (including titlebar minimize via `Resized`) with tracked state, and show/focus/visible-resize restores `NORMAL` + `Resume()`; unfocused for 60 s lowers the target without suspending so streaming stays alive; `--background` startup lowers the target until boot settles (`desktop/src-tauri/src/main.rs`). Minimized sentinel bounds (`-32000`) are never persisted |
| Vite chunks | Removed dead radix/lucide `manualChunks` rules; heavy engines stay Rollup-split on-demand dynamic chunks and `dist-spa/index.html` preloads only `vendor-react` (forced engine chunks were tested and rejected because Vite hoisted the preload helper into `vendor-mermaid`, pulling mermaid into boot) |
| `be-server` | `orderflow` stream producer exits when the client channel closes; imagery cache (32 entries / 24 MB); economics series cache (64 entries, TTL-swept); stock-intelligence lock entries removed once unused; `safe_http` caches one shared `reqwest::Client` per timeout profile |
| Tauri browser | `hide-all` closes and drains hidden child webviews instead of leaving their renderer processes resident (`desktop/src-tauri/src/browser.rs`) |
| Python startup | `deps.service` lazy proxy; `routes.py` eager vs deferred router groups loaded on first matching path / OpenAPI (`ml` now deferred too); `harness.quant`, `harness.quant.discovery`, `harness.quantlibs`, `harness.stats`, `harness.factors`, `harness.ml`, `harness.trading_team` and `harness.research_mode` export lazily; quant tool-name allowlists live in lightweight `tool_names.py` modules; numpy resolves lazily in quant strategy/data/indicators; `graph.execute_run` deferred; warmers moved to `_deferred_warmers()` (20 s default). Measured `import harness.main`: **137.4 MB / 1,846 modules** (from 210.7 MB / 2,467 this pass; 269 MB / 3,580 baseline), numpy/pandas not imported, ~2.1 s vs ~3.7 s |

## Still planned (not yet implemented)

- Rate-limit bucket maps remain keyed by client key (bounded in practice to
  loopback clients); single-slot caches are inherently bounded.
- `agent-memory.db`'s `MarketBarSeries` / global event-log tables grow without
  age pruning (the run-child retention covers terminal runs, not these tables).
- Remaining frontend symbol/quote caches keyed by arbitrary symbol/search input
  should get explicit caps when next touched.
- Embedding `be-server` inside the desktop process and lazy-starting the Python
  harness would consolidate Task Manager process groups; not done yet.
