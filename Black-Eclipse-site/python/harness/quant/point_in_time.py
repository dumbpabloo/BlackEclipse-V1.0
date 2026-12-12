"""Bi-temporal (point-in-time) data firewall and survivorship-bias guards.

Prevents two silent backtest killers:
1. **Look-ahead / restatement leakage** — enforces both ``event_time <= as_of``
   and ``known_time <= as_of``, resolving multiple revisions of the same
   ``(symbol, event_time)`` to the latest revision known at or before ``as_of``.
2. **Survivorship bias** — resolves point-in-time universe membership and
   injects terminal-value / delisting-return rows for delisted instruments.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence


@dataclass(frozen=True)
class LookaheadViolation:
    symbol: str
    event_time: str
    known_time: str
    as_of: str
    reason: str

    def to_dict(self) -> dict[str, str]:
        return {
            "symbol": self.symbol,
            "eventTime": self.event_time,
            "knownTime": self.known_time,
            "asOf": self.as_of,
            "reason": self.reason,
        }


def _ts(value: Any) -> str:
    return str(value or "").strip()


def detect_lookahead_leak(
    rows: Iterable[Mapping[str, Any]],
    *,
    as_of: str,
    event_key: str = "timestamp",
    known_key: str = "knownAt",
    symbol_key: str = "symbol",
) -> list[LookaheadViolation]:
    """Return every row whose event_time or known_time is strictly after ``as_of``."""
    cutoff = _ts(as_of)
    if not cutoff:
        raise ValueError("as_of timestamp is required")
    violations: list[LookaheadViolation] = []
    for row in rows:
        ev = _ts(row.get(event_key))
        kn = _ts(row.get(known_key)) or ev
        sym = str(row.get(symbol_key) or "")
        if ev and ev > cutoff:
            violations.append(
                LookaheadViolation(sym, ev, kn, cutoff, "event_time_after_as_of")
            )
        elif kn and kn > cutoff:
            violations.append(
                LookaheadViolation(sym, ev, kn, cutoff, "known_time_after_as_of")
            )
    return violations


def filter_point_in_time(
    rows: Iterable[Mapping[str, Any]],
    *,
    as_of: str,
    event_key: str = "timestamp",
    known_key: str = "knownAt",
    symbol_key: str = "symbol",
) -> list[dict[str, Any]]:
    """Filter rows to what was knowable at ``as_of``, keeping the latest revision.

    For each ``(symbol, event_time)`` key, if multiple revisions exist with
    ``known_time <= as_of``, the revision with the largest ``known_time`` wins.
    Rows with ``event_time > as_of`` or ``known_time > as_of`` are excluded.
    """
    cutoff = _ts(as_of)
    if not cutoff:
        raise ValueError("as_of timestamp is required")
    best: dict[tuple[str, str], tuple[str, dict[str, Any]]] = {}
    for row in rows:
        ev = _ts(row.get(event_key))
        kn = _ts(row.get(known_key)) or ev
        if not ev or ev > cutoff or kn > cutoff:
            continue
        sym = str(row.get(symbol_key) or "")
        key = (sym, ev)
        prev = best.get(key)
        if prev is None or kn >= prev[0]:
            best[key] = (kn, dict(row))
    ordered = sorted(best.items(), key=lambda item: (item[0][1], item[0][0]))
    return [entry[1] for _key, entry in ordered]


def as_of_universe(
    memberships: Sequence[Mapping[str, Any]],
    *,
    as_of: str,
) -> list[str]:
    """Return sorted symbols that were members of a universe at ``as_of``.

    Each membership record has ``symbol``, ``addedAt`` (inclusive), and optional
    ``removedAt`` (exclusive; ``None`` means still active).
    """
    cutoff = _ts(as_of)
    if not cutoff:
        raise ValueError("as_of timestamp is required")
    active: set[str] = set()
    for rec in memberships:
        sym = str(rec.get("symbol") or "").strip().upper()
        added = _ts(rec.get("addedAt"))
        removed = _ts(rec.get("removedAt"))
        if not sym or not added:
            continue
        if added <= cutoff and (not removed or cutoff < removed):
            active.add(sym)
    return sorted(active)


def apply_delisting_returns(
    series: Mapping[str, Sequence[Mapping[str, Any]]],
    delistings: Sequence[Mapping[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """Append terminal-value / delisting-return bars for delisted symbols.

    Each delisting record has ``symbol``, ``delistedAt``, and either
    ``terminalPrice`` or ``delistingReturn`` (e.g. ``-1.0`` for total wipeout).
    Original series is never mutated.
    """
    by_symbol: dict[str, dict[str, Any]] = {
        str(d["symbol"]).strip().upper(): dict(d)
        for d in delistings
        if d.get("symbol") and d.get("delistedAt")
    }
    out: dict[str, list[dict[str, Any]]] = {}
    for symbol, rows in series.items():
        copied = [dict(r) for r in rows]
        info = by_symbol.get(symbol.strip().upper())
        if info and copied:
            last = copied[-1]
            last_close = float(last.get("close", 0.0))
            delist_ts = _ts(info["delistedAt"])
            if "terminalPrice" in info and info["terminalPrice"] is not None:
                term_price = max(0.0, float(info["terminalPrice"]))
            else:
                ret = float(info.get("delistingReturn", -1.0))
                term_price = max(0.0, last_close * (1.0 + ret))
            if _ts(last.get("timestamp")) < delist_ts:
                copied.append(
                    {
                        "symbol": symbol,
                        "timestamp": delist_ts,
                        "knownAt": delist_ts,
                        "open": term_price,
                        "high": term_price,
                        "low": term_price,
                        "close": term_price,
                        "volume": 0.0,
                        "delisted": True,
                        "delistingReason": str(info.get("reason") or "delisted"),
                    }
                )
        out[symbol] = copied
    return out


__all__ = [
    "LookaheadViolation",
    "apply_delisting_returns",
    "as_of_universe",
    "detect_lookahead_leak",
    "filter_point_in_time",
]
