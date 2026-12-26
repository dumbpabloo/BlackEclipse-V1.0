"""Pre-computed, age-stamped read-only Market-Intel snapshots & optional Adanos sentiment.

All read paths are strictly read-only and never trigger live web scrapes per
request. Live snapshot reads pass through `annotate_payload_freshness` so
expired or partially stale collections are flagged honestly (`stale: True`,
`available: False` on expired leaves) without discarding diagnostic content.
Historical stock analysis remains accessible regardless of age.
"""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Iterator, Optional

from .quality import annotate_payload_freshness

DEFAULT_INTEL_MAX_AGE_SECONDS = float(os.getenv("MARKET_INTEL_MAX_AGE_SECONDS", "86400"))
NEWS_CATEGORIES: tuple[str, ...] = ("equities", "macro", "crypto", "commodities")
ADANOS_SENTIMENT_URL = os.getenv("ADANOS_API_URL", "https://api.adanos.ai/v1/sentiment/stocks")

HttpGet = Callable[[str, dict[str, Any], dict[str, str]], Awaitable[Any]]

_SCHEMA = """
CREATE TABLE IF NOT EXISTS MarketIntelSnapshot (
  snapshotId  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  scopeKey    TEXT NOT NULL DEFAULT 'global',
  payloadJson TEXT NOT NULL,
  isEstimated INTEGER NOT NULL DEFAULT 0,
  source      TEXT NOT NULL DEFAULT 'local',
  createdAt   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_market_intel_lookup
  ON MarketIntelSnapshot(kind, scopeKey, createdAt DESC);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id() -> str:
    return f"mintel_{uuid.uuid4().hex[:16]}"


def _default_path() -> str:
    override = os.environ.get("MARKET_INTEL_DB_PATH") or os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


class MarketIntelStore:
    """SQLite store for age-stamped read-only market-intel snapshots."""

    def __init__(self, path: Optional[str] = None) -> None:
        self.path = str(path or _default_path())
        with self._connect() as db:
            db.executescript(_SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=15.0)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA busy_timeout = 15000")
        try:
            yield db
        finally:
            db.close()

    def save_snapshot(
        self,
        kind: str,
        payload: dict[str, Any],
        *,
        scope_key: str = "global",
        is_estimated: bool = False,
        source: str = "local",
        created_at: Optional[str] = None,
    ) -> dict[str, Any]:
        k = str(kind or "").strip().lower()
        scope = str(scope_key or "global").strip()
        if k == "stock_analysis":
            scope = scope.upper()
        else:
            scope = scope.lower()
        sid = _new_id()
        ts = created_at or _now()
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute(
                    "INSERT INTO MarketIntelSnapshot "
                    "(snapshotId,kind,scopeKey,payloadJson,isEstimated,source,createdAt) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (sid, k, scope, json.dumps(payload, sort_keys=True), 1 if is_estimated else 0, source, ts),
                )
                db.commit()
            except Exception:
                db.rollback()
                raise
        return {
            "snapshotId": sid,
            "kind": k,
            "scopeKey": scope,
            "isEstimated": bool(is_estimated),
            "source": source,
            "createdAt": ts,
        }

    def get_latest(
        self,
        kind: str,
        scope_key: str = "global",
        *,
        max_age_seconds: float = DEFAULT_INTEL_MAX_AGE_SECONDS,
        now: Optional[datetime] = None,
    ) -> dict[str, Any]:
        k = str(kind or "").strip().lower()
        scope = scope_key.strip().upper() if k == "stock_analysis" else scope_key.strip().lower()
        with self._connect() as db:
            row = db.execute(
                "SELECT * FROM MarketIntelSnapshot WHERE kind=? AND scopeKey=? "
                "ORDER BY createdAt DESC LIMIT 1",
                (k, scope),
            ).fetchone()
        if row is None:
            return annotate_payload_freshness(
                {
                    "kind": k,
                    "scopeKey": scope,
                    "available": False,
                    "created_at": None,
                    "is_estimated": False,
                    "data": None,
                },
                max_age_seconds=max_age_seconds,
                now=now,
            )
        base = {
            "snapshotId": row["snapshotId"],
            "kind": k,
            "scopeKey": scope,
            "source": row["source"],
            "is_estimated": bool(row["isEstimated"]),
            "created_at": row["createdAt"],
            "available": True,
            **json.loads(row["payloadJson"]),
        }
        return annotate_payload_freshness(base, max_age_seconds=max_age_seconds, now=now)

    def get_history(self, kind: str, scope_key: str, *, limit: int = 20) -> dict[str, Any]:
        """Historical snapshots stay readable regardless of age."""
        k = str(kind or "").strip().lower()
        scope = scope_key.strip().upper() if k == "stock_analysis" else scope_key.strip().lower()
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM MarketIntelSnapshot WHERE kind=? AND scopeKey=? "
                "ORDER BY createdAt DESC LIMIT ?",
                (k, scope, max(1, min(int(limit), 200))),
            ).fetchall()
        items = [
            {
                "snapshotId": r["snapshotId"],
                "source": r["source"],
                "is_estimated": bool(r["isEstimated"]),
                "created_at": r["createdAt"],
                **json.loads(r["payloadJson"]),
            }
            for r in rows
        ]
        return {"kind": k, "scopeKey": scope, "count": len(items), "items": items}

    def get_news(
        self,
        *,
        category: Optional[str] = None,
        limit: int = 20,
        max_age_seconds: float = DEFAULT_INTEL_MAX_AGE_SECONDS,
        now: Optional[datetime] = None,
    ) -> dict[str, Any]:
        cats = [category.strip().lower()] if category and category.strip() else list(NEWS_CATEGORIES)
        grouped: list[dict[str, Any]] = []
        with self._connect() as db:
            for cat in cats:
                row = db.execute(
                    "SELECT * FROM MarketIntelSnapshot WHERE kind='news_grouped' AND scopeKey=? "
                    "ORDER BY createdAt DESC LIMIT 1",
                    (cat,),
                ).fetchone()
                if row is None:
                    continue
                payload = json.loads(row["payloadJson"])
                items = list(payload.get("items") or [])[: max(1, min(int(limit), 100))]
                grouped.append({
                    "category": cat,
                    "source": row["source"],
                    "created_at": row["createdAt"],
                    "available": True,
                    "items": items,
                })
        return annotate_payload_freshness(
            {"categories": grouped, "readOnly": True},
            max_age_seconds=max_age_seconds,
            now=now,
        )

    def get_overview(
        self,
        *,
        max_age_seconds: float = DEFAULT_INTEL_MAX_AGE_SECONDS,
        now: Optional[datetime] = None,
    ) -> dict[str, Any]:
        component_updated_at: dict[str, Optional[str]] = {}
        with self._connect() as db:
            for comp, kind in (
                ("macro_signals", "macro_signals"),
                ("etf_flows", "etf_flows"),
                ("news", "news_grouped"),
                ("stock_analysis", "stock_analysis"),
            ):
                row = db.execute(
                    "SELECT createdAt FROM MarketIntelSnapshot WHERE kind=? "
                    "ORDER BY createdAt DESC LIMIT 1",
                    (kind,),
                ).fetchone()
                component_updated_at[comp] = row["createdAt"] if row else None
        return annotate_payload_freshness(
            {"component_updated_at": component_updated_at, "readOnly": True},
            max_age_seconds=max_age_seconds,
            now=now,
        )


# ── Optional Adanos Social Sentiment ─────────────────────────────────────────
async def _default_adanos_get(url: str, params: dict[str, Any], headers: dict[str, str]) -> Any:
    import httpx

    async with httpx.AsyncClient(timeout=8.0) as client:
        resp = await client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        return resp.json()


async def fetch_adanos_sentiment(
    symbol: str,
    *,
    api_key: Optional[str] = None,
    http_get: Optional[HttpGet] = None,
) -> dict[str, Any]:
    """Optionally enrich a stock with Adanos Reddit/X/News/Polymarket sentiment.

    Returns an honest UNAVAILABLE payload when `ADANOS_API_KEY` is absent so
    zero-config installs never fail or fabricate sentiment.
    """
    sym = str(symbol or "").strip().upper()
    key = (api_key if api_key is not None else os.getenv("ADANOS_API_KEY") or "").strip()
    if not key:
        return {
            "available": False,
            "symbol": sym,
            "source": "adanos",
            "reason": "ADANOS_API_KEY_UNCONFIGURED",
        }
    fetcher = http_get or _default_adanos_get
    try:
        raw = await fetcher(
            f"{ADANOS_SENTIMENT_URL.rstrip('/')}/{sym}",
            {},
            {"Authorization": f"Bearer {key}"},
        )
        data = raw if isinstance(raw, dict) else {}
        return {
            "available": True,
            "symbol": sym,
            "source": "adanos",
            "fetched_at": _now(),
            "reddit": data.get("reddit"),
            "x_fintwit": data.get("x") or data.get("fintwit"),
            "news": data.get("news"),
            "polymarket": data.get("polymarket"),
            "overall": data.get("overall"),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "available": False,
            "symbol": sym,
            "source": "adanos",
            "reason": str(exc),
        }


# ── Agent-facing read-only tool ──────────────────────────────────────────────
_DEFAULT_INTEL_STORE: Optional[MarketIntelStore] = None


def get_default_intel_store() -> MarketIntelStore:
    global _DEFAULT_INTEL_STORE
    if _DEFAULT_INTEL_STORE is None:
        _DEFAULT_INTEL_STORE = MarketIntelStore()
    return _DEFAULT_INTEL_STORE


async def market_intel_snapshot_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    store = get_default_intel_store()
    section = str(args.get("section") or "overview").strip().lower()
    if section == "overview":
        payload = store.get_overview()
        return (
            f"Market-intel overview (available={payload['available']}, stale={payload['stale']}).",
            payload,
        )
    if section == "macro_signals":
        payload = store.get_latest("macro_signals")
        return f"Macro signals snapshot (available={payload['available']}, stale={payload['stale']}).", payload
    if section == "etf_flows":
        payload = store.get_latest("etf_flows")
        return (
            f"ETF flows snapshot (available={payload['available']}, stale={payload['stale']}, "
            f"estimated={payload.get('is_estimated', False)}).",
            payload,
        )
    if section == "news":
        payload = store.get_news(category=args.get("category"), limit=int(args.get("limit", 15)))
        return f"Grouped news snapshot ({len(payload.get('categories', []))} categories, stale={payload['stale']}).", payload
    if section == "stock_latest":
        sym = str(args.get("symbol") or "").strip().upper()
        payload = store.get_latest("stock_analysis", scope_key=sym)
        return f"Latest stock analysis for {sym} (available={payload['available']}, stale={payload['stale']}).", payload
    if section == "stock_history":
        sym = str(args.get("symbol") or "").strip().upper()
        payload = store.get_history("stock_analysis", scope_key=sym, limit=int(args.get("limit", 20)))
        return f"{payload['count']} historical stock analysis snapshot(s) for {sym}.", payload
    return f"Unknown market_intel section {section!r}.", {"available": False, "error": "UNKNOWN_SECTION"}


def register_market_intel_tools(registry: Any) -> None:
    from ..tools import ToolDefinition

    registry.register(ToolDefinition(
        name="market_intel_snapshot",
        description="Read pre-computed, age-stamped Market-Intel snapshots (overview, macro_signals, "
                    "etf_flows, grouped news, stock_latest, stock_history). Strictly read-only.",
        input_schema={
            "type": "object",
            "properties": {
                "section": {
                    "type": "string",
                    "enum": ["overview", "macro_signals", "etf_flows", "news", "stock_latest", "stock_history"],
                },
                "category": {"type": "string", "enum": ["equities", "macro", "crypto", "commodities"]},
                "symbol": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
        },
        handler=market_intel_snapshot_tool,
        permission="read",
        risk="none",
        tags=("market", "intel", "snapshots"),
        domain="market",
    ))


MARKET_INTEL_TOOLS = ("market_intel_snapshot",)


__all__ = [
    "ADANOS_SENTIMENT_URL",
    "DEFAULT_INTEL_MAX_AGE_SECONDS",
    "MARKET_INTEL_TOOLS",
    "MarketIntelStore",
    "NEWS_CATEGORIES",
    "fetch_adanos_sentiment",
    "get_default_intel_store",
    "market_intel_snapshot_tool",
    "register_market_intel_tools",
]
