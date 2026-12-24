"""The `StrategySpec` schema the agent sees (ADR-H242).

The quant tools declare their inputs as JSON Schema. `create_strategy` used to
declare its `strategy` argument as a bare `object`, so the model had to guess
the shape from validation errors. The schema here publishes the REAL spec
fields with a minimal working example — it is derived from the same model the
engine validates, so it cannot drift.

Kept in its own module so `quant/tools.py` stays under the size ceiling.
"""

from __future__ import annotations

import json
from typing import Any

#: The minimal working spec, exactly as the agent must write it.
#:
#: This is a real, executable example — not prose. The conformance test parses
#: it through the same `parse_strategy`/`validate_strategy` path the tool uses,
#: so the documentation and the validator can never disagree again.
MINIMAL_STRATEGY_EXAMPLE: dict[str, Any] = {
    "id": "mom",
    "name": "Momentum",
    "universe": {"symbols": ["SPY"]},
    "indicators": [{"id": "f", "type": "sma", "params": {"period": 50}}],
    "rules": {
        "entry": {
            "long": {
                "conditions": [
                    {"left": {"ref": "close"}, "op": "cross_above", "right": {"ref": "f"}}
                ]
            }
        },
        "exit": {
            "long": {
                "conditions": [
                    {"left": {"ref": "close"}, "op": "cross_below", "right": {"ref": "f"}}
                ]
            }
        },
    },
}

#: The strategy spec, as the agent must write it.
STRATEGY_SCHEMA: dict[str, Any] = {
    "type": "object",
    "description": (
        "The strategy spec. id and name are required; every other block has "
        "defaults. universe.symbols = the instruments; timeframes.primary = the "
        "bar size (e.g. '1d'); indicators = [{id, type, params}] where type is a "
        "registered indicator (sma, ema, rsi, macd, roc, atr, bollinger); "
        "rules.entry/rules.exit = the entry and exit conditions, nested per side "
        "as rules.entry.long / rules.entry.short with {conditions: [{left, op, "
        "right}]} (a flat rules.entry is rejected with the expected path). An "
        "operand is {ref}, {value} or {expr}; expr supports + - * /, min/max, "
        "neg/abs and a causal lag ({\"op\":\"lag\",\"operand\":{\"ref\":\"high\"},"
        "\"bars\":1} is the previous bar's high). Unknown fields are rejected, not "
        "ignored. stop_loss/trailing_stop with type 'atr' (and position_sizing "
        "type 'atr') need a declared atr indicator or an explicit atr_indicator; "
        "without one the stop is never placed. "
        "risk = the exposure limits (max_position_pct, max_gross_exposure, "
        "max_open_positions, allow_long/allow_short); position_sizing = "
        "{type: 'percent_equity', value: 1.0}; execution = the cost assumptions "
        "(commission, slippage, spread — an object, or a plain number as "
        "shorthand for a fixed per-trade cost). A minimal working spec: "
        + json.dumps(MINIMAL_STRATEGY_EXAMPLE, separators=(",", ":"))
        + "."
    ),
    "properties": {
        "id": {"type": "string", "description": "Stable id, e.g. 'momentum-50'."},
        "name": {"type": "string"},
        "description": {"type": "string"},
        "version": {"type": "string", "description": "Semver, e.g. '1.0.0'."},
        "asset_class": {"type": "string"},
        "universe": {
            "type": "object",
            "properties": {
                "asset_classes": {"type": "array", "items": {"type": "string"}},
                "symbols": {"type": "array", "items": {"type": "string"}},
            },
        },
        "timeframes": {
            "type": "object",
            "properties": {
                "primary": {"type": "string", "description": "e.g. '1d', '1h'."},
                "confirmation": {"type": "array", "items": {"type": "string"}},
            },
        },
        "indicators": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "type": {"type": "string"},
                    "params": {"type": "object"},
                    "source": {"type": "string"},
                    "timeframe": {"type": "string"},
                },
            },
        },
        "rules": {
            "type": "object",
            "properties": {
                "entry": {
                    "type": "object",
                    "description": "Nested per side: {long: {conditions: [...]}, short: ...}.",
                    "properties": {
                        "long": {"type": "object"},
                        "short": {"type": "object"},
                    },
                },
                "exit": {
                    "type": "object",
                    "description": "Nested per side, plus stop_loss/take_profit/trailing_stop.",
                    "properties": {
                        "long": {"type": "object"},
                        "short": {"type": "object"},
                        "stop_loss": {"type": "object"},
                        "take_profit": {"type": "object"},
                        "trailing_stop": {"type": "object"},
                        "time_stop_bars": {"type": "integer"},
                    },
                },
            },
        },
        "risk": {"type": "object"},
        "position_sizing": {"type": "object"},
        "execution": {"type": "object"},
        "metadata": {"type": "object"},
    },
    "required": ["id", "name"],
}


__all__ = ["MINIMAL_STRATEGY_EXAMPLE", "STRATEGY_SCHEMA"]
