# rust/ — native backend workspace & workers

This directory hosts two independent Cargo roots:

1. **Backend workspace (`Cargo.toml`)** — the incremental Rust backend crates replacing the Node.js/Next.js front door while keeping Python (`python/harness/`) as a supervised sidecar:
   - `crates/be-core/` — Desktop channels (`Stable` 3100/8767, `Dev` 3101/8768), `BE_DATA_DIR` / `BE_DB_PATH` resolution, and the `HARNESS_PY_URL` remote split-brain guard (mirrors `scripts/lib/channels.js` and `src/lib/db.ts`).
   - `crates/be-db/` — Async SQLite (`sqlx` + WAL mode, 5s `busy_timeout`, `foreign_keys = ON`) layer for `jdds.db` with Prisma-compatible models (`Market`, `Asset`, `Price`, `IndexQuote`, `NewsItem`, `PriceAlert`, `TradingAccount`, `Strategy`, `Trade`, `SystemConfig`) and read-only Axum routes (`/api/db/health`, `/api/db/markets`, `/api/db/quote/{symbol}`, `/api/db/indices`, `/api/db/stocks`, `/api/db/search`, `/api/db/news`, `/api/db/alerts`, `/api/db/accounts`, `/api/db/strategies`, `/api/db/trades`).
   - `crates/be-cli/` — Native zero-Node Rust CLI (`channels`, `doctor`, `status`, `help`) reusing `be-core`, `be-db`, `be-secrets`, and `be-supervisor`.
   - `crates/be-secrets/` — Local OS credential vault using **Windows Credential Manager** (`CredWriteW` / `CredReadW` / `CredDeleteW`, scoped per channel), env-override precedence, masked hints, sidecar export, and Axum routes for `/api/provider-keys` and simplified local `/api/auth/me`.
   - `crates/be-supervisor/` — Coalescing Python FastAPI sidecar supervisor with interpreter discovery (`discovery.rs`: `BE_PYTHON`/`PYTHON`, bundled `python/vendor`, venv, PATH), uvicorn `LaunchSpec` builder, and Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) cleanup.
   - `crates/be-proxy/` — Zero-buffering Axum + `reqwest` HTTP/SSE reverse proxy for Python-owned `/api/*` routes (`X-Harness-Operator` injection, `Last-Event-ID` preservation, honest `503` on outage) with strangler-fig fallback logging and `fallback_hits` counter exposed in `/health`.
   - `crates/be-server/` — Unified loopback Axum binary (`be-server`) composing `be-core`, `be-db`, `be-secrets`, `be-supervisor`, `be-proxy`, and static Vite `dist-spa/` asset serving (with path-traversal protection and graceful Ctrl+C shutdown).

   The verified Next.js → Python passthrough table lives in `rust/route-parity.json`
   (compiled into `be-proxy` and read by `npm run rust:parity`, which reports how
   many of the 532 Next API routes are already covered without Node/Next). The
   full retirement plan is [`docs/rust-retirement-plan.md`](../docs/rust-retirement-plan.md).

   Run tests & tools (from `Black-Eclipse-site/`):
   ```bash
   npm run rust:test     # cargo test --manifest-path rust/Cargo.toml
   npm run rust:build    # release build of be-server.exe
   npm run rust:server   # run unified loopback Axum server
   npm run rust:doctor   # native zero-Node doctor check
   ```

2. **Video render worker (`fframes-worker/`)** — intentionally excluded from the backend workspace because it requires FFmpeg 9 dev build + `libclang` and pins edition 2024.
   **Read first:** [`docs/video-pipeline.md`](../docs/video-pipeline.md).
