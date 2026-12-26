"""Read-only / paper-scoped local SKILL.md manifests for external agents.

Serves concise, self-describing `SKILL.md` documents so external coding/trading
agents (Claude Code, Codex, Cursor, OpenCode) can inspect Black Eclipse's local
loopback capabilities without guessing endpoints.

Security boundary:
  * Loopback-only, read-only or simulation-only surfaces.
  * NEVER exposes live-broker execution (`trade/`), credentials, or security
    policy overrides.
"""

from __future__ import annotations

from typing import Any, Optional

_MANIFESTS: dict[str, dict[str, str]] = {
    "eclipse-overview": {
        "title": "Black Eclipse — Local Agent Capabilities",
        "scope": "read-only / simulation-only (loopback)",
        "content": """---
name: eclipse-overview
description: Bootstrap guide for external agents connecting to Black Eclipse's local loopback read-only and paper-trading surfaces.
---

# Black Eclipse Local Agent Guide

Black Eclipse runs locally on loopback (`http://127.0.0.1:<harness-port>`).

## Security & Scope Rules
- **Simulation & read-only only:** External manifests never expose live broker execution (`trade/`).
- **Never fabricate financial data:** Missing data returns `UNAVAILABLE`; stale or heuristic data is explicitly labelled.

## Available Child Manifests
| Manifest | Endpoint | Purpose |
|---|---|---|
| `paper-portfolio` | `GET /skills/manifest/paper-portfolio` | Forward paper-trading accounts, orders, marks, Polymarket settlements |
| `quant-shootout` | `GET /skills/manifest/quant-shootout` | Multi-model trading shootout scorecards |
| `polymarket-data` | `GET /skills/manifest/polymarket-data` | Direct public Gamma + CLOB prediction-market reads |
| `signal-quality` | `GET /skills/manifest/signal-quality` | 5-dimension heuristic signal quality scoring |
| `research-export` | `GET /skills/manifest/research-export` | Anonymized CSV/JSON research dataset exports |
""",
    },
    "paper-portfolio": {
        "title": "Black Eclipse — Forward Paper Trading",
        "scope": "simulation-only",
        "content": """---
name: paper-portfolio
description: Inspect and simulate forward paper-trading accounts, orders, marks, and Polymarket auto-settlements on Black Eclipse.
---

# Forward Paper Trading (Simulation Only)

No broker adapter is reachable through these endpoints.

## Endpoints
- `GET /paper/capabilities` — verify simulation-only paper runtime
- `GET /paper/accounts` — list accounts, cash, realized PnL, open positions
- `POST /paper/accounts` — create a paper account
- `POST /paper/accounts/{account_id}/orders` — submit `buy` / `sell` / `short` / `cover` (enforces opposite-side guard and `.SH`/`.SZ` 100-share buy lots)
- `POST /paper/accounts/{account_id}/mark` — mark open positions to market (accepts valid `0.0` prices; refuses missing prices)
- `GET /paper/accounts/{account_id}/settlements` — list resolved settlements
- `POST /paper/accounts/{account_id}/settle-polymarket` — settle resolved Polymarket paper positions at `1.0` / `0.0`
""",
    },
    "quant-shootout": {
        "title": "Black Eclipse — Multi-Model Trading Shootouts",
        "scope": "read-only / simulation-only",
        "content": """---
name: quant-shootout
description: Read ranked multi-model trading shootout runs, equity curves, financial metrics, and USD inference costs.
---

# Multi-Model Trading Shootout

## Endpoints
- `GET /paper/shootouts` — list recent shootout runs
- `GET /paper/shootouts/{run_id}` — full ranked contender scorecard (Sharpe, Sortino, Calmar, Max Drawdown, `costUsd`, `returnPerDollar`, `reconciledOk`)
""",
    },
    "polymarket-data": {
        "title": "Black Eclipse — Polymarket Public Data",
        "scope": "read-only",
        "content": """---
name: polymarket-data
description: Query public Polymarket Gamma market metadata and CLOB orderbooks directly without routing discovery traffic through a proxy.
---

# Polymarket Public Data (Read-Only)

## Public Endpoints (Direct)
- Gamma markets: `https://gamma-api.polymarket.com/markets?slug=<slug>`
- CLOB orderbook: `https://clob.polymarket.com/book?token_id=<token_id>`

## Harness Agent Tools
- `polymarket_search_markets(query, limit, active_only)`
- `polymarket_get_market(slug | condition_id | token_id)`
- `polymarket_get_orderbook(token_id)`
""",
    },
    "signal-quality": {
        "title": "Black Eclipse — 5D Signal Quality Scorer",
        "scope": "read-only / heuristic",
        "content": """---
name: signal-quality
description: Extract structured predictions and score theses, journal notes, or bot signals across 5 heuristic dimensions.
---

# Signal Quality Scorer (`heuristic-v1`)

All scores carry `heuristic: true, eclipseVerified: false`.

## Endpoints
- `POST /paper/signal-quality/score` — extract prediction and compute 0–5 weighted score (`verifiability`, `evidence`, `specificity`, `novelty`, `review`)
- `GET /paper/signal-quality?agent_id=&symbol=&source_type=` — list persisted scores
""",
    },
    "research-export": {
        "title": "Black Eclipse — Anonymized Research Exports",
        "scope": "read-only / operator-gated",
        "content": """---
name: research-export
description: Export anonymized CSV/JSON datasets and JSON Schemas from Black Eclipse's local SQLite research tables.
---

# Anonymized Research Exports

Exports are **anonymized by default** (hashed account/agent/bot IDs, redacted secret/PII keys). Set `public_structure_only=true` to also hash free-text columns.

## Endpoints
- `GET /share/research/datasets` — list available dataset names
- `GET /share/research/export/{dataset_name}.json` — JSON rows
- `GET /share/research/export/{dataset_name}.csv` — RFC-4180 CSV
- `GET /share/research/schema/{dataset_name}` — JSON Schema
""",
    },
}


def list_external_manifests() -> list[dict[str, str]]:
    return [
        {"name": name, "title": spec["title"], "scope": spec["scope"]}
        for name, spec in sorted(_MANIFESTS.items())
    ]


def get_external_manifest(name: str) -> Optional[dict[str, Any]]:
    key = str(name or "").strip().lower()
    if key in ("skill.md", "overview", "index"):
        key = "eclipse-overview"
    spec = _MANIFESTS.get(key)
    if spec is None:
        return None
    return {
        "name": key,
        "title": spec["title"],
        "scope": spec["scope"],
        "content": spec["content"].strip() + "\n",
        "readOnly": True,
        "liveBrokerAccess": False,
    }


__all__ = ["get_external_manifest", "list_external_manifests"]
