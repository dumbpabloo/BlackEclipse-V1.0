"""Universal Broker CSV Importer — deterministic, stdlib-only fill parser.

Parses broker trade export CSVs into normalized trade dicts matching the Journal
write contract (`journal_tools._WRITE_FIELDS`), plus summary diagnostics.
Supports:

  * `generic`     — `timestamp,symbol,side,qty,price,fee`
  * `ibkr`        — Interactive Brokers Activity / Flex Trades CSV
  * `tradingview` — TradingView trade list CSV
  * `schwab`      — Charles Schwab transaction history CSV

Honesty rule: rows missing a symbol, quantity, or price are never guessed or
fabricated — they are recorded in `skipped` with an explicit reason.
"""

from __future__ import annotations

import csv
import io
from typing import Any, Optional

SUPPORTED_FORMATS: tuple[str, ...] = ("auto", "generic", "ibkr", "tradingview", "schwab")


def _norm_header(name: str) -> str:
    return str(name or "").strip().lower().replace("_", " ").replace("-", " ")


def _to_float(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text or text in ("-", "--", "N/A", "n/a"):
        return None
    negative = text.startswith("(") and text.endswith(")")
    if negative:
        text = text[1:-1].strip()
    text = text.replace(",", "").replace("$", "")
    if not text:
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    return -abs(val) if negative else val


def _normalize_side(raw: Any, qty: Optional[float] = None) -> Optional[str]:
    text = str(raw or "").strip().lower()
    if text in ("buy", "long", "bot", "b", "entry long", "open long"):
        return "long"
    if text in ("sell", "short", "sld", "s", "entry short", "open short"):
        return "short"
    if qty is not None and qty != 0:
        return "long" if qty > 0 else "short"
    return None


def detect_broker_csv_format(headers: list[str]) -> str:
    """Detect broker CSV format from header names.

    Order matters: TradingView also uses `Date/Time`, so check TradingView and
    Schwab signatures before IBKR.
    """
    norm = {_norm_header(h) for h in headers}
    if "trade #" in norm or "price usd" in norm or ("signal" in norm and "type" in norm):
        return "tradingview"
    if "action" in norm and "fees & comm" in norm:
        return "schwab"
    if "t. price" in norm or "comm/fee" in norm or "buy/sell" in norm:
        return "ibkr"
    return "generic"


def _pick(row: dict[str, str], *candidates: str) -> Optional[str]:
    lowered = {_norm_header(k): v for k, v in row.items()}
    for name in candidates:
        val = lowered.get(_norm_header(name))
        if val is not None and str(val).strip() != "":
            return str(val).strip()
    return None


def _parse_row(row: dict[str, str], fmt: str, row_num: int) -> tuple[Optional[dict[str, Any]], Optional[dict[str, Any]]]:
    if fmt == "ibkr":
        symbol = _pick(row, "symbol")
        qty = _to_float(_pick(row, "quantity", "qty"))
        price = _to_float(_pick(row, "t. price", "price"))
        fee = _to_float(_pick(row, "comm/fee", "commission", "fee")) or 0.0
        ts = _pick(row, "date/time", "trade date", "timestamp")
        side = _normalize_side(_pick(row, "buy/sell", "side", "action"), qty)
    elif fmt == "tradingview":
        symbol = _pick(row, "symbol", "ticker") or "UNKNOWN"
        qty = _to_float(_pick(row, "contracts", "qty", "quantity"))
        price = _to_float(_pick(row, "price usd", "price", "entry price"))
        fee = _to_float(_pick(row, "commission", "fee")) or 0.0
        ts = _pick(row, "date/time", "time", "timestamp")
        side = _normalize_side(_pick(row, "type", "side", "signal"), qty)
        if symbol == "UNKNOWN":
            symbol = None
    elif fmt == "schwab":
        symbol = _pick(row, "symbol")
        qty = _to_float(_pick(row, "quantity", "qty"))
        price = _to_float(_pick(row, "price"))
        fee = _to_float(_pick(row, "fees & comm", "fee", "commission")) or 0.0
        ts = _pick(row, "date", "timestamp")
        side = _normalize_side(_pick(row, "action", "side"), qty)
    else:
        symbol = _pick(row, "symbol", "ticker")
        qty = _to_float(_pick(row, "qty", "quantity", "size"))
        price = _to_float(_pick(row, "price", "entry", "fill price"))
        fee = _to_float(_pick(row, "fee", "commission", "fees")) or 0.0
        ts = _pick(row, "timestamp", "time", "date", "entry time", "entrytime")
        side = _normalize_side(_pick(row, "side", "direction", "action"), qty)

    if not symbol:
        return None, {"row": row_num, "reason": "missing symbol"}
    if qty is None or qty == 0:
        return None, {"row": row_num, "reason": "missing or zero quantity"}
    if price is None:
        return None, {"row": row_num, "reason": "missing price"}
    if not side:
        return None, {"row": row_num, "reason": "missing or unrecognized side/direction"}

    abs_qty = abs(qty)
    abs_fee = abs(fee)
    trade: dict[str, Any] = {
        "symbol": symbol.upper(),
        "direction": side,
        "entry": price,
        "quantity": abs_qty,
        "fee": abs_fee,
        "notes": f"imported:{fmt}",
    }
    if ts:
        trade["entryTime"] = ts
    return trade, None


def parse_broker_csv(csv_text: str, *, fmt: str = "auto") -> dict[str, Any]:
    """Parse broker CSV text into normalized Journal trades and diagnostics."""
    chosen = str(fmt or "auto").strip().lower()
    if chosen not in SUPPORTED_FORMATS:
        raise ValueError(f"unsupported broker CSV format {fmt!r}; expected one of {SUPPORTED_FORMATS}")
    text = str(csv_text or "").lstrip("\ufeff")
    if not text.strip():
        return {
            "format": chosen if chosen != "auto" else "generic",
            "tradeCount": 0,
            "skippedCount": 0,
            "totalFees": 0.0,
            "totalNotional": 0.0,
            "bySymbol": {},
            "trades": [],
            "skipped": [],
        }

    reader = csv.DictReader(io.StringIO(text))
    headers = list(reader.fieldnames or [])
    resolved_fmt = detect_broker_csv_format(headers) if chosen == "auto" else chosen

    trades: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    by_symbol: dict[str, dict[str, Any]] = {}
    total_fees = 0.0
    total_notional = 0.0

    for row_num, row in enumerate(reader, start=2):
        if not any(str(v or "").strip() for v in row.values()):
            continue
        trade, err = _parse_row(row, resolved_fmt, row_num)
        if err is not None:
            skipped.append(err)
            continue
        assert trade is not None
        trades.append(trade)
        notional = float(trade["entry"]) * float(trade["quantity"])
        fee = float(trade["fee"])
        total_notional += notional
        total_fees += fee
        bucket = by_symbol.setdefault(trade["symbol"], {"count": 0, "notional": 0.0, "fees": 0.0})
        bucket["count"] += 1
        bucket["notional"] = round(bucket["notional"] + notional, 4)
        bucket["fees"] = round(bucket["fees"] + fee, 4)

    return {
        "format": resolved_fmt,
        "tradeCount": len(trades),
        "skippedCount": len(skipped),
        "totalFees": round(total_fees, 4),
        "totalNotional": round(total_notional, 4),
        "bySymbol": by_symbol,
        "trades": trades,
        "skipped": skipped,
    }


__all__ = ["SUPPORTED_FORMATS", "detect_broker_csv_format", "parse_broker_csv"]
