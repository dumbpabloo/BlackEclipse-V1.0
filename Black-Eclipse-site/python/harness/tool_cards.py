"""Deterministic data cards projected from a tool result.

A card is rendered from the PAYLOAD, never from model prose. The model cannot
change a figure on it: the card builder reads `result.data`, picks a bounded set
of display fields/rows, and stamps a sha256 of the source payload. Unknown shapes
fall back to a generic card (or nothing); they never produce a broken card.

This module is presentation only. It does not authorize, fetch or compute; the
tool already did, and the card is a projection of what it returned.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

CARD_SCHEMA_VERSION = 1
MAX_FIELDS = 8
MAX_ROWS = 8
MAX_COLUMNS = 6
MAX_TEXT = 160


def _s(value: Any, limit: int = MAX_TEXT) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return f"{value}"
    text = str(value).strip()
    return text[:limit]


def _num(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _envelope(data: dict[str, Any]) -> dict[str, Any]:
    env = data.get("envelope")
    return env if isinstance(env, dict) else {}


def _status(data: dict[str, Any]) -> str:
    env = _envelope(data)
    verdict = str(env.get("qualityVerdict") or "").upper()
    status = str(data.get("status") or "").upper()
    if env.get("stale") is True or verdict in ("STALE", "UNAVAILABLE") or status in ("UNAVAILABLE", "STALE"):
        return "stale" if env.get("stale") is True or verdict == "STALE" else "unavailable"
    return "ok"


def _as_of(data: dict[str, Any]) -> str:
    env = _envelope(data)
    for key in ("observationTimestamp", "retrievalTimestamp"):
        value = env.get(key)
        if value:
            return _s(value)
    for key in ("asOf", "as_of", "timestamp", "retrievedAt", "date"):
        value = data.get(key)
        if value:
            return _s(value)
    return ""


def _source(data: dict[str, Any]) -> str:
    env = _envelope(data)
    for key in ("provider", "source", "sourceId", "source_id"):
        value = env.get(key)
        if value:
            return _s(value)
    for key in ("provider", "source", "sourceId", "source_id"):
        value = data.get(key)
        if value:
            return _s(value)
    return ""


def _symbol(data: dict[str, Any]) -> str:
    for key in ("symbol", "ticker", "instrument", "instrumentId"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            return _s(value)
    return ""


def _field(label: str, value: Any, unit: str = "", delta: Any = None) -> dict[str, Any]:
    field = {"label": _s(label, 40), "value": _s(value)}
    if unit:
        field["unit"] = _s(unit, 16)
    number = _num(delta)
    if number is not None:
        field["delta"] = number
    return field


def _scalars(data: dict[str, Any], *, exclude: set[str], limit: int = MAX_FIELDS) -> list[dict[str, Any]]:
    fields: list[dict[str, Any]] = []
    for key, value in data.items():
        if len(fields) >= limit:
            break
        if key in exclude or key.startswith("_"):
            continue
        if value is None or isinstance(value, (dict, list)):
            continue
        if isinstance(value, str) and len(value) > MAX_TEXT:
            continue
        label = key.replace("_", " ").strip()
        fields.append(_field(label[:40], value))
    return fields


def _table_from(rows: Any) -> Optional[dict[str, Any]]:
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return None
    columns: list[dict[str, Any]] = []
    for key in list(rows[0].keys())[:MAX_COLUMNS]:
        if key.startswith("_"):
            continue
        columns.append({"key": str(key), "label": str(key).replace("_", " ")[:40]})
    if not columns:
        return None
    body = []
    for row in rows[:MAX_ROWS]:
        if not isinstance(row, dict):
            continue
        body.append({column["key"]: _s(row.get(column["key"])) for column in columns})
    if not body:
        return None
    return {"columns": columns, "rows": body}


def _quote_card(name: str, data: dict[str, Any]) -> dict[str, Any]:
    fields: list[dict[str, Any]] = []
    for key, label in (
        ("price", "Price"), ("last", "Last"), ("close", "Close"), ("value", "Value"),
        ("change", "Change"), ("changePercent", "Change %"), ("volume", "Volume"),
        ("rate", "Rate"), ("bid", "Bid"), ("ask", "Ask"),
    ):
        if key in data and data[key] is not None:
            fields.append(_field(label, data[key]))
    if not fields:
        fields = _scalars(data, exclude={"status", "envelope", "analysis"})
    return {
        "schemaVersion": CARD_SCHEMA_VERSION,
        "kind": "quote",
        "title": _s(data.get("name") or data.get("symbol") or "Quote"),
        "symbol": _symbol(data),
        "asOf": _as_of(data),
        "source": _source(data),
        "status": _status(data),
        "fields": fields[:MAX_FIELDS],
        "table": None,
        "note": "",
    }


def _history_card(name: str, data: dict[str, Any]) -> dict[str, Any]:
    rows = data.get("rows") or data.get("data") or data.get("series") or data.get("bars")
    fields: list[dict[str, Any]] = []
    if isinstance(rows, list) and rows:
        closes: list[float] = []
        for row in rows:
            if isinstance(row, dict):
                value = row.get("close") or row.get("Close") or row.get("value") or row.get("adjClose")
                number = _num(value)
                if number is not None:
                    closes.append(number)
        if closes:
            fields.append(_field("Observations", len(closes)))
            fields.append(_field("First", closes[0]))
            fields.append(_field("Last", closes[-1]))
            fields.append(_field("Range", f"{min(closes):.4g} – {max(closes):.4g}"))
    if not fields:
        fields = _scalars(data, exclude={"rows", "data", "series", "bars", "status", "envelope", "analysis"})
    table = _table_from(rows)
    return {
        "schemaVersion": CARD_SCHEMA_VERSION,
        "kind": "price_history",
        "title": _s(data.get("name") or data.get("symbol") or "Price history"),
        "symbol": _symbol(data),
        "asOf": _as_of(data),
        "source": _source(data),
        "status": _status(data),
        "fields": fields[:MAX_FIELDS],
        "table": table,
        "note": "Rows are the first page of the result." if table else "",
    }


def _results_card(kind: str, title: str, data: dict[str, Any]) -> dict[str, Any]:
    rows = data.get("results") or data.get("rows") or data.get("data") or data.get("items")
    table = _table_from(rows)
    fields = _scalars(
        data, exclude={"results", "rows", "data", "items", "status", "envelope", "analysis"},
        limit=4,
    )
    return {
        "schemaVersion": CARD_SCHEMA_VERSION,
        "kind": kind,
        "title": _s(data.get("name") or title),
        "symbol": _symbol(data),
        "asOf": _as_of(data),
        "source": _source(data),
        "status": _status(data),
        "fields": fields,
        "table": table,
        "note": "" if table else "The result carried no tabular rows.",
    }


def _generic_card(name: str, data: dict[str, Any]) -> Optional[dict[str, Any]]:
    if not isinstance(data, dict) or not data:
        return None
    fields = _scalars(data, exclude={"status", "envelope", "analysis"})
    table = None
    for key in ("rows", "data", "results", "items"):
        table = _table_from(data.get(key))
        if table:
            break
    if not fields and not table:
        return None
    return {
        "schemaVersion": CARD_SCHEMA_VERSION,
        "kind": "generic",
        "title": name.replace("_", " ")[:80],
        "symbol": _symbol(data),
        "asOf": _as_of(data),
        "source": _source(data),
        "status": _status(data),
        "fields": fields,
        "table": table,
        "note": "",
    }


def build_tool_card(name: str, data: Any) -> Optional[dict[str, Any]]:
    """Project one bounded card from a tool result, or None when there is no data."""
    if not isinstance(data, dict) or not data:
        return None
    try:
        lowered = str(name or "").lower()
        if lowered in ("market_get_quote", "get_quote") or lowered.endswith("_quote"):
            card = _quote_card(lowered, data)
        elif lowered in ("market_get_ohlcv", "get_historical_prices") or "ohlcv" in lowered or "history" in lowered:
            card = _history_card(lowered, data)
        elif "option" in lowered:
            card = _results_card("options_chain", "Options chain", data)
        elif lowered.startswith("sec_") or "filing" in lowered:
            card = _results_card("sec_filing", "SEC filing", data)
        elif lowered in ("research_search", "research_search_news", "web_search", "get_news"):
            card = _results_card("web_search", "Search results", data)
        elif "screen" in lowered:
            card = _results_card("screener", "Screen results", data)
        else:
            card = _generic_card(lowered, data)
        if card is None:
            return None
        payload = json.dumps(data, default=str, ensure_ascii=False, sort_keys=True)
        card["payloadSha256"] = hashlib.sha256(payload.encode("utf-8", errors="replace")).hexdigest()
        return card
    except Exception:  # noqa: BLE001 - a card is additive; a projection bug is no card
        return None


__all__ = ["CARD_SCHEMA_VERSION", "build_tool_card"]
