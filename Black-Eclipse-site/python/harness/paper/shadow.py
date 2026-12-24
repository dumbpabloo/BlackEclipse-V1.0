"""Shadow / personal strategy: deterministic rule extraction, replay, comparison.

LLM-proposed rules arrive here as DATA and are validated against a narrow schema;
nothing is executed as code. Replay is a deterministic filter over the user's
journal trades with explicit excluded counts and missing-field assumptions. A
shadow paper account is bound to the rule hash so changing the rules cannot
silently reuse the same forward account.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

from .store import PaperError, PaperLedger

RULE_KEYS = {
    "symbols", "sessions", "setups", "directions", "riskPct", "stopPct",
    "targetR", "entry",
}
PRICE_FIELDS = {"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"}
OPS = {">", ">=", "<", "<=", "==", "!=", "cross_above", "cross_below"}


class ShadowError(ValueError):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message}


def _rule_hash(rules: dict[str, Any]) -> str:
    raw = json.dumps(rules, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _string_list(value: Any, name: str, *, upper: bool = True) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, (list, tuple)):
        raise ShadowError("INVALID_RULES", f"{name} must be a list")
    out: list[str] = []
    for item in value:
        text = str(item).strip()
        if not text:
            continue
        out.append(text.upper() if upper else text.lower())
    return sorted(set(out))


def _positive(value: Any, name: str) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, bool):
        raise ShadowError("INVALID_RULES", f"{name} must be a number")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ShadowError("INVALID_RULES", f"{name} must be a number") from None
    if number != number or number <= 0:
        raise ShadowError("INVALID_RULES", f"{name} must be positive")
    return number


def validate_rules(raw: Any) -> dict[str, Any]:
    """Validate rule JSON. Unknown keys and code-like shapes are refused."""
    if not isinstance(raw, dict):
        raise ShadowError("INVALID_RULES", "rules must be an object")
    unknown = sorted(set(raw) - RULE_KEYS)
    if unknown:
        raise ShadowError(
            "INVALID_RULES", f"unknown rule key(s): {', '.join(unknown)}"
        )
    rules: dict[str, Any] = {}
    symbols = _string_list(raw.get("symbols"), "symbols")
    if symbols:
        rules["symbols"] = symbols
    sessions = _string_list(raw.get("sessions"), "sessions", upper=False)
    if sessions:
        rules["sessions"] = sessions
    setups = _string_list(raw.get("setups"), "setups", upper=False)
    if setups:
        rules["setups"] = setups
    directions = _string_list(raw.get("directions"), "directions")
    if directions:
        bad = [d for d in directions if d not in ("LONG", "SHORT")]
        if bad:
            raise ShadowError("INVALID_RULES", "directions must be long/short")
        rules["directions"] = directions
    for key in ("riskPct", "stopPct", "targetR"):
        number = _positive(raw.get(key), key)
        if number is not None:
            if key == "riskPct" and number > 100:
                raise ShadowError("INVALID_RULES", "riskPct cannot exceed 100")
            rules[key] = number
    entries = raw.get("entry")
    if entries is not None:
        if not isinstance(entries, list) or not entries:
            raise ShadowError("INVALID_RULES", "entry must be a non-empty list")
        clean: list[dict[str, Any]] = []
        for index, item in enumerate(entries[:50]):
            if not isinstance(item, dict):
                raise ShadowError("INVALID_RULES", f"entry[{index}] must be an object")
            op = str(item.get("op") or "")
            if op not in OPS:
                raise ShadowError("INVALID_RULES", f"entry[{index}] has unsupported op")
            row: dict[str, Any] = {"op": op}
            for side in ("left", "right"):
                value = item.get(side)
                if isinstance(value, bool) or value is None:
                    raise ShadowError(
                        "INVALID_RULES", f"entry[{index}].{side} must be a price field or number"
                    )
                if isinstance(value, (int, float)):
                    row[side] = float(value)
                else:
                    text = str(value).strip()
                    if text not in PRICE_FIELDS:
                        raise ShadowError(
                            "INVALID_RULES",
                            f"entry[{index}].{side} must be one of {sorted(PRICE_FIELDS)}",
                        )
                    row[side] = text
            clean.append(row)
        rules["entry"] = clean
    return rules


def _trade_pnl(trade: dict[str, Any]) -> Optional[float]:
    value = trade.get("pnl")
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def _metrics(trades: list[dict[str, Any]]) -> dict[str, Any]:
    pnls = [p for p in (_trade_pnl(t) for t in trades) if p is not None]
    missing = len(trades) - len(pnls)
    wins = sum(1 for p in pnls if p > 0)
    total = sum(pnls)
    gross_loss = -sum(p for p in pnls if p < 0)
    gross_profit = sum(p for p in pnls if p > 0)
    return {
        "tradeCount": len(trades),
        "pricedTrades": len(pnls),
        "missingPnlCount": missing,
        "netPnl": round(total, 8) if pnls else None,
        "winRate": round(wins / len(pnls), 6) if pnls else None,
        "expectancy": round(total / len(pnls), 8) if pnls else None,
        "profitFactor": round(gross_profit / gross_loss, 6) if gross_loss > 0 else None,
        "pnlAvailable": bool(pnls),
    }


def extract_rules(
    trades: Any, *, proposed_rules: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Derive conservative rule JSON from journal trades (+ validated proposals)."""
    if not isinstance(trades, list):
        raise ShadowError("INVALID_REQUEST", "trades must be a list")
    clean = [t for t in trades if isinstance(t, dict)]
    assumptions: list[str] = []
    provided = validate_rules(proposed_rules) if proposed_rules is not None else {}
    observed: dict[str, Any] = {
        "symbols": sorted({str(t.get("symbol") or "").upper()
                           for t in clean if str(t.get("symbol") or "").strip()}),
        "sessions": sorted({str(t.get("session") or "").strip().lower()
                            for t in clean if str(t.get("session") or "").strip()}),
        "setups": sorted({str(t.get("setupName") or t.get("setupId") or "").strip().lower()
                          for t in clean if str(t.get("setupName") or t.get("setupId") or "").strip()}),
        "directions": sorted({str(t.get("direction") or "").strip().upper()
                              for t in clean
                              if str(t.get("direction") or "").strip().upper() in ("LONG", "SHORT")}),
    }
    rules: dict[str, Any] = {}
    for key in ("symbols", "sessions", "setups", "directions"):
        if provided.get(key):
            rules[key] = provided[key]
        elif observed[key]:
            rules[key] = observed[key]
        else:
            assumptions.append(f"no {key} observed in the journal sample; dimension left open")
    for key in ("riskPct", "stopPct", "targetR"):
        if provided.get(key) is not None:
            rules[key] = provided[key]
        elif key not in provided:
            assumptions.append(f"{key} not supplied; replay does not apply this filter")
    if provided.get("entry"):
        rules["entry"] = provided["entry"]
    else:
        assumptions.append(
            "entry timing/indicator conditions were not supplied; replay filters "
            "only symbol/session/setup/direction"
        )
    return {
        "rules": rules,
        "ruleHash": _rule_hash(rules),
        "assumptions": assumptions,
        "sampleSize": len(clean),
        "observed": observed,
        "mode": "shadow",
        "simulation": True,
    }


def _filter_reason(rules: dict[str, Any], trade: dict[str, Any]) -> Optional[str]:
    symbol = str(trade.get("symbol") or "").strip().upper()
    if rules.get("symbols") and symbol not in rules["symbols"]:
        return "symbol"
    session = str(trade.get("session") or "").strip().lower()
    if rules.get("sessions") and session not in rules["sessions"]:
        return "session"
    setup = str(trade.get("setupName") or trade.get("setupId") or "").strip().lower()
    if rules.get("setups") and setup not in rules["setups"]:
        return "setup"
    direction = str(trade.get("direction") or "").strip().upper()
    if rules.get("directions") and direction not in rules["directions"]:
        return "direction"
    return None


def replay(rules: Any, trades: Any) -> dict[str, Any]:
    clean_rules = validate_rules(rules)
    if not isinstance(trades, list):
        raise ShadowError("INVALID_REQUEST", "trades must be a list")
    clean = [t for t in trades if isinstance(t, dict)]
    decisions: list[dict[str, Any]] = []
    included: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for trade in clean:
        reason = _filter_reason(clean_rules, trade)
        row = {
            "tradeId": trade.get("id"),
            "symbol": trade.get("symbol"),
            "included": reason is None,
            "reason": reason,
            "_trade": trade,
        }
        decisions.append(row)
        (included if reason is None else excluded).append(row)
    assumptions: list[str] = []
    if any("entryTime" not in t for t in clean):
        assumptions.append("entry timing absent on some trades; intraday rules not evaluated")
    return {
        "rules": clean_rules,
        "ruleHash": _rule_hash(clean_rules),
        "decisions": decisions,
        "included": _metrics([d["_trade"] for d in included]),
        "excluded": _metrics([d["_trade"] for d in excluded]),
        "assumptions": assumptions,
        "mode": "shadow",
        "simulation": True,
    }


def compare(
    rules: Any, trades: Any, *,
    journal_marks: Optional[dict[str, float]] = None,
    paper_ledger: Optional[PaperLedger] = None,
    paper_account_id: str = "",
) -> dict[str, Any]:
    """Compare the rule strategy against the user's actual journal outcomes.

    Delta attribution reports, per dimension value, the P&L of trades the rules
    excluded, so a difference is explainable. Missing journal marks or paper
    marks are listed explicitly; nothing is estimated.
    """
    replay_result = replay(rules, trades)
    clean_rules = replay_result["rules"]
    clean = [t for t in trades if isinstance(t, dict)]
    exclusions: dict[str, dict[str, float]] = {
        "symbol": {}, "session": {}, "setup": {}, "direction": {},
    }
    for decision in replay_result["decisions"]:
        if decision["included"]:
            continue
        trade = decision["_trade"]
        pnl = _trade_pnl(trade)
        if pnl is None:
            continue
        dim = decision["reason"]
        if dim == "symbol":
            key = str(trade.get("symbol") or "").upper()
        elif dim == "session":
            key = str(trade.get("session") or "").strip().lower()
        elif dim == "setup":
            key = str(trade.get("setupName") or trade.get("setupId") or "").strip().lower()
        else:
            key = str(trade.get("direction") or "").strip().upper()
        bucket = exclusions[dim]
        bucket[key] = round(bucket.get(key, 0.0) + pnl, 8)
    missing: list[str] = []
    paper_marks: dict[str, float] = {}
    if paper_ledger is not None and paper_account_id:
        account = paper_ledger.get_account(paper_account_id)
        for mark in paper_ledger.list_marks(paper_account_id):
            paper_marks[str(mark["createdAt"])[:10]] = max(
                float(mark["nav"]), paper_marks.get(str(mark["createdAt"])[:10], 0.0)
            )
    else:
        account = None
        missing.append("paper account not supplied; forward NAV comparison unavailable")
    if journal_marks:
        for day in sorted(set(paper_marks) | {str(k)[:10] for k in journal_marks}):
            if day not in paper_marks:
                missing.append(f"paper mark missing for {day}")
            if day not in {str(k)[:10] for k in journal_marks}:
                missing.append(f"journal mark missing for {day}")
    else:
        missing.append("journal marks not supplied; mark-by-mark comparison unavailable")
    return {
        "ruleHash": replay_result["ruleHash"],
        "rules": clean_rules,
        "personal": _metrics(clean),
        "ruleStrategy": replay_result["included"],
        "replay": replay_result,
        "delta": {
            "netPnl": (
                round(
                    (replay_result["included"]["netPnl"] or 0.0)
                    - (_metrics(clean)["netPnl"] or 0.0), 8,
                )
                if replay_result["included"]["pnlAvailable"] else None
            ),
            "excludedPnlByDimension": {
                dim: dict(sorted(values.items())) for dim, values in exclusions.items()
            },
        },
        "paperAccount": account,
        "paperMarks": paper_marks,
        "unresolved": sorted(set(missing + replay_result["assumptions"])),
        "mode": "shadow",
        "simulation": True,
    }


def bind_shadow_account(
    ledger: PaperLedger, account_id: str, rules: Any, *,
    universe: Optional[list[str]] = None,
) -> dict[str, Any]:
    """Bind a paper account to the rule set's hash (frozen snapshot semantics)."""
    clean = validate_rules(rules)
    rule_hash = _rule_hash(clean)
    return ledger.bind_strategy(
        account_id,
        strategy_id=f"shadow:{rule_hash}",
        strategy_hash=rule_hash,
        strategy_version="1",
        config={"rules": clean, "kind": "shadow"},
        universe=list(universe or clean.get("symbols") or []),
    )


__all__ = [
    "ShadowError", "bind_shadow_account", "compare", "extract_rules",
    "replay", "validate_rules",
]
