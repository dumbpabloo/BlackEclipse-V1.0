# BlackEclipse — desktop app and agent harness

This folder is the application. For the product story, features, screenshots and
proof, read the [root README](../README.md) first.

Black Eclipse is an open-source agentic harness for finance: a native desktop app
that puts cited research, deterministic Python math, backtesting, portfolio
tracking and gated trading behind one agent runtime. Everything runs on your
machine with your own model — no account, no telemetry, no hosted server.

## Architecture at a glance

```
Tauri 2 desktop shell (desktop/src-tauri/)
  └──► Rust be-server (127.0.0.1:3100, Axum + SQLx)
         ├──► Vite SPA (dist-spa/)
         ├──► JDDS (jdds.db, local SQLite market-data vault)
         └──► Python agent harness (FastAPI + LangChain + LangGraph, supervised)
```

- **The desktop app is the product.** It owns its loopback server, the Python
  harness and the rendered UI. There is no hosted website or browser deployment
  lane.
- **JDDS** (`jdds.db`, created on first run) is the local market-data vault:
  assets, prices, index quotes, news, source health and research metadata. Screens
  read from it rather than calling providers directly.
- **Unavailable data stays unavailable.** A source that is off, stale or
  unreachable renders `UNAVAILABLE`; demo data ships behind a visible `DEMO`
  banner. Without a configured model, an agent run fails honestly instead of
  falling back to a fake answer.
- **Two channels can run at once:** Stable (port 3100) and Dev (port 3101,
  isolated data).

## Tech stack

| Layer | Technology |
|---|---|
| Desktop shell | Tauri 2 (native WebView window) |
| Front-door server | Rust (`be-server`, Axum + SQLx) |
| UI | Vite + React 19 + TypeScript + Tailwind CSS v4 |
| Components | `@base-ui/react` (shadcn-style) |
| Agent runtime | Python 3.12 (FastAPI + LangChain + LangGraph) |
| Storage | SQLite (`jdds.db`, `agent-memory.db`, `eclipse-memory.db`) |
| Charts | ECharts, Plotly |

## Getting started

### Prerequisites

- Node.js 22+ and npm (enforced by `package.json` `engines`)
- Rust and the Tauri prerequisites to build the desktop shell from source — see
  [`desktop/README.md`](desktop/README.md)
- Python is provisioned by `npm install`; you do not need a system Python

### Install and run

```bash
# 1. Install dependencies (also provisions the Python agent stack)
npm install

# 2. Build and open the desktop app
npm run desktop:dev      # Dev channel: isolated data, port 3101
# or
npm run desktop:refresh  # Stable channel: promote the build, port 3100
```

On a packaged install, launch **Black Eclipse** from the Start menu or
Applications — it starts its own loopback server. `npm run desktop:doctor`
prints the window, port, served build, harness and provider state in one screen.

### Scripts

| Script | Description |
|---|---|
| `npm run desktop:live` | Reload the open window against your source changes |
| `npm run desktop:dev` | Build and launch the Dev channel (isolated data, port 3101) |
| `npm run desktop:refresh` | Build, promote and open the Stable channel (port 3100) |
| `npm run desktop:doctor` | One-screen window / port / build / harness / provider status |
| `npm run build` | Build the Vite SPA + Rust `be-server` desktop payload |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` |
| `npm test` | Vitest + Python + eval gates |
| `npm run check:all` | The full release gate |

## Configuration (all optional)

The app runs fully without environment variables. Copy `.env.example` to `.env`
to configure:

| Variable | Purpose |
|---|---|
| `CRON_SECRET` | Guards server-to-server calls to mutating endpoints (`Authorization: Bearer <secret>`) and the non-loopback harness bind |
| `HARNESS_AUTH` / `HARNESS_AUTH_SECRET` | `required` + a random secret is mandatory before any non-loopback bind; a missing secret fails closed (503) |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OLLAMA_BASE_URL` | Power the agent. Keys can also be set in **Settings · AI**; pointing at Ollama needs no key |
| `CONNECTOR_SECRET_KEY` | Base64 32-byte key used to encrypt operator data-source credentials at rest; locally a gitignored `.connector-key` is generated on first use |

## Security model

The app ships open (no accounts), so anyone can clone and run it. Mutating API
routes (refresh, settings, scraper, cron, research agents) accept:

1. Same-origin browser requests (the app's own UI), always;
2. Requests carrying `Authorization: Bearer <CRON_SECRET>` or `x-api-key`, when
   `CRON_SECRET` is configured;
3. Non-browser requests only while the server is on loopback.

Expensive endpoints rate-limit per client. Outbound feed URLs are validated
against an SSRF allowlist (public http(s) hosts only). Stored model keys never
leave the server — the settings API reports only whether a key exists.

## Documentation

New to the codebase? Start with [`docs/OVERVIEW.md`](docs/OVERVIEW.md), then
follow the reading order in [`docs/README.md`](docs/README.md):

| Doc | Answers |
|---|---|
| [`docs/OVERVIEW.md`](docs/OVERVIEW.md) | What is this, and what is the mental model? |
| [`docs/QUICKSTART.md`](docs/QUICKSTART.md) | How do I run it? |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | What are the layers? |
| [`docs/DATA-FLOW.md`](docs/DATA-FLOW.md) | Where does data come from? |
| [`docs/NAVIGATION.md`](docs/NAVIGATION.md) | Which file do I open to change X? |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Why is it built this way? |
| [`docs/GLOSSARY.md`](docs/GLOSSARY.md) | What does this word mean? |

Documentation rules and maintenance obligations are in
[`../AGENTS.md`](../AGENTS.md); the documentation index is
[`docs/README.md`](docs/README.md).

## Contributing

Contributions are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup,
the DCO sign-off, the CLA and the release gate.

## License

[MIT](LICENSE). The name, wordmark and logo are not licensed by MIT — see
[`../TRADEMARK.md`](../TRADEMARK.md).
