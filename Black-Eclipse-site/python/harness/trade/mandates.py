"""Bounded execution mandates for unattended graph runs (P3).

A mandate is an operator-created, expiring authorization for ONE broker
connection. It names the symbols, a margin cap and a maximum number of orders.
Live mandates are only created when the mandate is pinned to a workflow or bot,
are capped at a short TTL, and remain subject to the live arm and the graph
compiler's authorized-mode check - a mandate alone never enables live trading.

Every use is counted atomically, so a graph that loops cannot exceed the mandate.
Revocation is immediate.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from ..persistence import now_iso
from .model import BrokerConnection, ConnectionMode, TradeRefused

MAX_TTL_SECONDS = 7 * 24 * 60 * 60
# A live mandate may never outlive a trading day; the connection arm is shorter
# still, so an unattended live strategy needs both to be renewed.
LIVE_MAX_TTL_SECONDS = 24 * 60 * 60
DEFAULT_TTL_SECONDS = 24 * 60 * 60
MAX_ORDERS = 1000

_SCHEMA = """
CREATE TABLE IF NOT EXISTS TradingMandate (
  id           TEXT PRIMARY KEY,
  connectionId TEXT NOT NULL,
  mode         TEXT NOT NULL DEFAULT 'demo',
  symbols      TEXT NOT NULL DEFAULT '["*"]',
  maxOrders    INTEGER NOT NULL DEFAULT 20,
  maxMargin    REAL NOT NULL DEFAULT 0,
  ordersUsed   INTEGER NOT NULL DEFAULT 0,
  maxOrderNotional REAL NOT NULL DEFAULT 0,
  maxExposure  REAL NOT NULL DEFAULT 0,
  maxOrdersPerDay INTEGER NOT NULL DEFAULT 0,
  expiresAt    TEXT NOT NULL,
  revokedAt    TEXT,
  createdBy    TEXT NOT NULL DEFAULT 'operator',
  note         TEXT,
  createdAt    TEXT NOT NULL,
  lastUsedAt   TEXT,
  workflowId   TEXT,
  workflowVersion INTEGER,
  botId        TEXT,
  botVersion   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mandate_connection
  ON TradingMandate(connectionId, createdAt);
"""


def _loads(value: Optional[str], fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def _row(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "connectionId": row["connectionId"],
        "mode": row["mode"],
        "symbols": _loads(row["symbols"], ["*"]),
        "maxOrders": row["maxOrders"],
        "maxMargin": row["maxMargin"],
        "ordersUsed": row["ordersUsed"],
        "remainingOrders": max(0, int(row["maxOrders"]) - int(row["ordersUsed"])),
        "maxOrderNotional": row["maxOrderNotional"] if "maxOrderNotional" in row.keys() else 0,
        "maxExposure": row["maxExposure"] if "maxExposure" in row.keys() else 0,
        "maxOrdersPerDay": row["maxOrdersPerDay"] if "maxOrdersPerDay" in row.keys() else 0,
        "notionalUsed": row["notionalUsed"] if "notionalUsed" in row.keys() else 0,
        "dailyUsed": row["dailyUsed"] if "dailyUsed" in row.keys() else 0,
        "dailyDate": row["dailyDate"] if "dailyDate" in row.keys() else None,
        "exposureRemaining": max(
            0.0,
            float(row["maxExposure"] if "maxExposure" in row.keys() else 0)
            - float(row["notionalUsed"] if "notionalUsed" in row.keys() else 0),
        ) if float(row["maxExposure"] if "maxExposure" in row.keys() else 0) > 0 else None,
        "expiresAt": row["expiresAt"],
        "revokedAt": row["revokedAt"],
        "createdBy": row["createdBy"],
        "note": row["note"],
        "createdAt": row["createdAt"],
        "lastUsedAt": row["lastUsedAt"],
        "workflowId": row["workflowId"] if "workflowId" in row.keys() else None,
        "workflowVersion": row["workflowVersion"] if "workflowVersion" in row.keys() else None,
        "botId": row["botId"] if "botId" in row.keys() else None,
        "botVersion": row["botVersion"] if "botVersion" in row.keys() else None,
    }


def _parse(value: Any) -> Optional[datetime]:
    raw = str(value or "")
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def _active(row: Any) -> bool:
    if row["revokedAt"]:
        return False
    expires = _parse(row["expiresAt"])
    if expires is None or datetime.now(timezone.utc) >= expires:
        return False
    return int(row["ordersUsed"]) < int(row["maxOrders"])


def _covers_symbol(symbols: Any, symbol: str) -> bool:
    if not isinstance(symbols, list):
        return False
    wanted = str(symbol or "").upper()
    return any(str(item).strip().upper() in ("*", wanted) for item in symbols)


class TradingMandateStore:
    def __init__(self, store: Any) -> None:
        self._store = store
        self._ensure_schema()

    @property
    def _db(self):
        return self._store._db

    def _ensure_schema(self) -> None:
        self._db.executescript(_SCHEMA)
        # Existing databases predate the workflow pin columns.
        columns = {row["name"] for row in self._db.execute("PRAGMA table_info(TradingMandate)")}
        if "workflowId" not in columns:
            self._db.execute("ALTER TABLE TradingMandate ADD COLUMN workflowId TEXT")
        if "workflowVersion" not in columns:
            self._db.execute("ALTER TABLE TradingMandate ADD COLUMN workflowVersion INTEGER")
        # P5: a live mandate may instead be pinned to a BOT and the version of its
        # objective. Exactly one pin is required for live — a workflow or a bot.
        if "botId" not in columns:
            self._db.execute("ALTER TABLE TradingMandate ADD COLUMN botId TEXT")
        if "botVersion" not in columns:
            self._db.execute("ALTER TABLE TradingMandate ADD COLUMN botVersion INTEGER")
        # Per-order / cumulative exposure / per-day caps (additive).
        for name, ddl in (
            ("maxOrderNotional", "REAL NOT NULL DEFAULT 0"),
            ("maxExposure", "REAL NOT NULL DEFAULT 0"),
            ("maxOrdersPerDay", "INTEGER NOT NULL DEFAULT 0"),
            ("notionalUsed", "REAL NOT NULL DEFAULT 0"),
            ("dailyUsed", "INTEGER NOT NULL DEFAULT 0"),
            ("dailyDate", "TEXT"),
        ):
            if name not in columns:
                self._db.execute(f"ALTER TABLE TradingMandate ADD COLUMN {name} {ddl}")
        self._db.commit()

    def create(
        self,
        *,
        connection: BrokerConnection,
        symbols: list[str],
        max_orders: int,
        max_margin: float,
        ttl_seconds: int,
        note: str = "",
        created_by: str = "operator",
        workflow_id: str = "",
        workflow_version: int | None = None,
        bot_id: str = "",
        bot_version: int | None = None,
        max_order_notional: float = 0.0,
        max_exposure: float = 0.0,
        max_orders_per_day: int = 0,
    ) -> dict[str, Any]:
        if connection.mode not in (ConnectionMode.DEMO, ConnectionMode.LIVE):
            raise TradeRefused(
                "MANDATE_MODE_UNKNOWN",
                "the connection has no execution mode; set it to demo or live",
                status_code=403,
            )
        mode = connection.mode.value
        workflow_pinned = bool(workflow_id and workflow_version)
        bot_pinned = bool(bot_id and bot_version is not None)
        if mode == "live" and not (workflow_pinned or bot_pinned):
            raise TradeRefused(
                "MANDATE_WORKFLOW_REQUIRED",
                "a live mandate must pin the workflow, or the bot and objective "
                "version, that it authorizes",
                status_code=400,
            )
        cleaned = sorted({str(item).strip().upper() for item in symbols if str(item).strip()})
        if not cleaned:
            cleaned = ["*"]
        orders = max(1, min(int(max_orders or 20), MAX_ORDERS))
        margin = float(max_margin or 0)
        if margin <= 0:
            raise TradeRefused(
                "MANDATE_CAP_REQUIRED",
                "a mandate needs a positive maxMargin",
                status_code=400,
            )
        ceiling = LIVE_MAX_TTL_SECONDS if mode == "live" else MAX_TTL_SECONDS
        ttl = max(60, min(int(ttl_seconds or DEFAULT_TTL_SECONDS), ceiling))
        now = now_iso()
        mandate_id = f"mnd_{uuid.uuid4().hex[:12]}"
        expires = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat().replace(
            "+00:00", "Z"
        )
        per_order = max(0.0, float(max_order_notional or 0))
        exposure = max(0.0, float(max_exposure or 0))
        per_day = max(0, min(int(max_orders_per_day or 0), MAX_ORDERS))
        self._db.execute(
            """INSERT INTO TradingMandate
               (id, connectionId, mode, symbols, maxOrders, maxMargin, ordersUsed,
                maxOrderNotional, maxExposure, maxOrdersPerDay,
                expiresAt, createdBy, note, createdAt, workflowId, workflowVersion,
                botId, botVersion)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                mandate_id,
                connection.id,
                mode,
                json.dumps(cleaned),
                orders,
                margin,
                per_order,
                exposure,
                per_day,
                expires,
                created_by,
                str(note or "")[:400] or None,
                now,
                workflow_id or None,
                int(workflow_version) if workflow_version else None,
                bot_id or None,
                int(bot_version) if bot_version is not None else None,
            ),
        )
        self._db.commit()
        return self.get(mandate_id)  # type: ignore[return-value]

    def get(self, mandate_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM TradingMandate WHERE id=?", (str(mandate_id or ""),)
        ).fetchone()
        return _row(row) if row else None

    def list(self, connection_id: Optional[str] = None, limit: int = 50) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit or 50), 200))
        if connection_id:
            rows = self._db.execute(
                "SELECT * FROM TradingMandate WHERE connectionId=? "
                "ORDER BY createdAt DESC LIMIT ?",
                (connection_id, limit),
            ).fetchall()
        else:
            rows = self._db.execute(
                "SELECT * FROM TradingMandate ORDER BY createdAt DESC LIMIT ?", (limit,)
            ).fetchall()
        return [_row(row) for row in rows]

    def list_active(
        self, connection_id: Optional[str] = None, limit: int = 50,
    ) -> list[dict[str, Any]]:
        now = datetime.now(timezone.utc)
        active: list[dict[str, Any]] = []
        for data in self.list(connection_id, limit=limit):
            if data["revokedAt"] or int(data["remainingOrders"]) <= 0:
                continue
            expires = _parse(data["expiresAt"])
            if expires is not None and expires > now:
                active.append(data)
        return active

    def revoke(self, mandate_id: str) -> Optional[dict[str, Any]]:
        self._db.execute(
            "UPDATE TradingMandate SET revokedAt=? WHERE id=? AND revokedAt IS NULL",
            (now_iso(), str(mandate_id or "")),
        )
        self._db.commit()
        return self.get(mandate_id)

    def covers(
        self, mandate_id: str, *, connection_id: str, symbol: str, mode: str = "",
    ) -> bool:
        """Active, same connection, symbol allowed. Margin is checked at submit.

        `mode` is checked when supplied: a demo mandate must never authorize a
        live order and a live mandate must never authorize a demo one. Callers
        that resolve an execution mode always pass it, so the omission of the
        argument is not a way to bypass the check.
        """
        row = self._db.execute(
            "SELECT * FROM TradingMandate WHERE id=?", (str(mandate_id or ""),)
        ).fetchone()
        if row is None:
            return False
        data = _row(row)
        if mode and data["mode"] != mode:
            return False
        return (
            data["connectionId"] == connection_id
            and _active(row)
            and _covers_symbol(data["symbols"], symbol)
        )

    def verify(
        self, mandate_id: str, *, connection_id: str, symbol: str, margin: float,
        mode: str = "", workflow_id: str = "", bot_id: str = "",
        notional: float = 0.0,
    ) -> dict[str, Any]:
        row = self._db.execute(
            "SELECT * FROM TradingMandate WHERE id=?", (str(mandate_id or ""),)
        ).fetchone()
        if row is None:
            raise TradeRefused("MANDATE_NOT_FOUND", "that mandate does not exist", status_code=404)
        data = _row(row)
        if data["connectionId"] != connection_id:
            raise TradeRefused("MANDATE_CONNECTION_MISMATCH", "the mandate is for another connection", status_code=409)
        if mode and data["mode"] != mode:
            raise TradeRefused(
                "MANDATE_MODE_MISMATCH",
                f"the mandate is for {data['mode']} execution, not {mode}",
                status_code=409,
            )
        pinned_workflow = str(data.get("workflowId") or "")
        pinned_bot = str(data.get("botId") or "")
        if pinned_workflow:
            if str(workflow_id or "") != pinned_workflow:
                raise TradeRefused(
                    "MANDATE_WORKFLOW_MISMATCH",
                    "the mandate is pinned to a different workflow",
                    status_code=409,
                )
        elif pinned_bot:
            # A bot-pinned live mandate authorizes ONE bot at ONE objective
            # version. Editing the objective bumps the version and invalidates
            # the grant rather than silently re-arming it.
            if str(bot_id or "") != pinned_bot:
                raise TradeRefused(
                    "MANDATE_BOT_MISMATCH",
                    "the mandate is pinned to a different bot",
                    status_code=409,
                )
        else:
            # Every live mandate is pinned (enforced at creation). Reaching here
            # means a demo mandate, which is authorized by scope alone.
            if mode == "live":
                raise TradeRefused(
                    "MANDATE_UNPINNED",
                    "this live mandate names no workflow or bot; recreate it from "
                    "the thing it authorizes",
                    status_code=409,
                )
        if not _active(row):
            raise TradeRefused(
                "MANDATE_INACTIVE",
                "the mandate is expired, revoked or exhausted",
                status_code=409,
            )
        if not _covers_symbol(data["symbols"], symbol):
            raise TradeRefused(
                "MANDATE_SYMBOL_NOT_ALLOWED",
                f"the mandate does not allow {symbol}",
                status_code=403,
            )
        if float(margin or 0) > float(data["maxMargin"]):
            raise TradeRefused(
                "MANDATE_MARGIN_EXCEEDED",
                f"the order needs {float(margin):,.2f} margin, above the mandate's "
                f"{float(data['maxMargin']):,.2f} cap",
                status_code=403,
            )
        order_notional = max(0.0, float(notional or 0))
        per_order = float(data.get("maxOrderNotional") or 0)
        if per_order > 0 and order_notional > per_order:
            raise TradeRefused(
                "MANDATE_ORDER_NOTIONAL_EXCEEDED",
                f"the order notional {order_notional:,.2f} is above the mandate's "
                f"{per_order:,.2f} single-order cap",
                status_code=403,
            )
        exposure_cap = float(data.get("maxExposure") or 0)
        used_notional = float(data.get("notionalUsed") or 0)
        if exposure_cap > 0 and used_notional + order_notional > exposure_cap:
            raise TradeRefused(
                "MANDATE_EXPOSURE_EXCEEDED",
                f"this order would take cumulative notional to "
                f"{used_notional + order_notional:,.2f}, above the mandate's "
                f"{exposure_cap:,.2f} cap",
                status_code=403,
            )
        daily_cap = int(data.get("maxOrdersPerDay") or 0)
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        if daily_cap > 0 and str(data.get("dailyDate") or "") == today \
                and int(data.get("dailyUsed") or 0) >= daily_cap:
            raise TradeRefused(
                "MANDATE_DAILY_LIMIT",
                f"the mandate already used its {daily_cap} order(s) today",
                status_code=409,
            )
        return data

    def consume(self, mandate_id: str, *, notional: float = 0.0) -> dict[str, Any]:
        """Atomically count one order against the mandate and its caps."""
        now = now_iso()
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        order_notional = max(0.0, float(notional or 0))
        cursor = self._db.execute(
            """UPDATE TradingMandate
               SET ordersUsed=ordersUsed+1,
                   notionalUsed=notionalUsed+?,
                   dailyUsed=CASE WHEN dailyDate=? THEN dailyUsed+1 ELSE 1 END,
                   dailyDate=?,
                   lastUsedAt=?
               WHERE id=? AND revokedAt IS NULL
                 AND ordersUsed < maxOrders
                 AND expiresAt > ?
                 AND (maxOrderNotional <= 0 OR ? <= maxOrderNotional)
                 AND (maxExposure <= 0 OR notionalUsed + ? <= maxExposure)
                 AND (maxOrdersPerDay <= 0 OR dailyDate IS NULL OR dailyDate <> ?
                      OR dailyUsed < maxOrdersPerDay)""",
            (order_notional, today, today, now, str(mandate_id or ""), now,
             order_notional, order_notional, today),
        )
        self._db.commit()
        if cursor.rowcount <= 0:
            raise TradeRefused(
                "MANDATE_EXHAUSTED",
                "the mandate expired, was revoked, or reached an order/exposure "
                "cap",
                status_code=409,
            )
        row = self.get(mandate_id)
        if row is None:  # pragma: no cover - the update succeeded
            raise TradeRefused("MANDATE_NOT_FOUND", "the mandate disappeared", status_code=409)
        return row


__all__ = [
    "DEFAULT_TTL_SECONDS",
    "LIVE_MAX_TTL_SECONDS",
    "MAX_ORDERS",
    "MAX_TTL_SECONDS",
    "TradingMandateStore",
]
