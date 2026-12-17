"""Built-in Chart Tool examples and catalog vocabulary."""

from __future__ import annotations

from typing import Any

KINDS = ["overlay", "pane", "dock", "study"]
PLACEMENTS = ["overlay", "pane", "dock"]
DATA_NEEDS = [
    "bars", "quote", "trades", "footprint", "profile",
    "depthSnapshot", "depthHistory", "liquidations", "rollup",
]
CAPABILITIES = ["trades", "depth", "depthHistory", "liquidations"]
DRAW_PRIMITIVES = [
    "line", "histogram", "bars", "candles", "cells", "heatmap", "markers",
    "rule", "zone", "text", "table", "gauge", "legend", "readout", "unavailable",
]
EXPR_FUNCTIONS = [
    "abs", "add", "clip", "cumsum", "diff", "div", "ema", "log", "max", "min",
    "mul", "ratio", "rolling_max", "rolling_mean", "rolling_min", "rolling_std",
    "rolling_sum", "shift", "sqrt", "sub", "sum",
]

EXAMPLES: list[dict[str, Any]] = [
    {
        "slug": "cvd",
        "name": "CVD",
        "description": "Cumulative volume delta from stored or live trade prints, with a rolling signal line.",
        "category": "orderflow",
        "manifest": {
            "id": "cvd",
            "name": "CVD",
            "version": "1.0.0",
            "kind": "pane",
            "description": "Cumulative volume delta with a rolling mean signal.",
            "params": {
                "signalPeriod": {"type": "int", "default": 10, "min": 2, "max": 200, "label": "Signal period"},
            },
            "dataNeeds": ["bars", "trades"],
            "capabilities": ["trades"],
            "render": {"mode": "declarative", "paneHeight": 0.22},
            "settingsSchema": {"showSignal": True, "showHistogram": True},
        },
        "source": {
            "compute": {
                "cvd": "cumsum(delta)",
                "signal": "rolling_mean(cvd, signalPeriod)",
            },
            "draw": [
                {"t": "histogram", "values": "delta", "upColor": "#22c55e", "downColor": "#ef4444", "label": "Delta", "showIf": "showHistogram"},
                {"t": "line", "values": "cvd", "color": "#a78bfa", "width": 2, "label": "CVD"},
                {"t": "line", "values": "signal", "color": "#f59e0b", "width": 1, "dashed": True, "label": "Signal", "showIf": "showSignal"},
                {"t": "readout", "values": "cvd", "label": "CVD", "format": "number"},
            ],
        },
    },
    {
        "slug": "volume-bubbles",
        "name": "Volume bubbles",
        "description": "Plot large trade prints on the price pane; circle size scales with notional.",
        "category": "orderflow",
        "manifest": {
            "id": "volume-bubbles",
            "name": "Volume bubbles",
            "version": "1.0.0",
            "kind": "overlay",
            "description": "Large prints at their trade time and price.",
            "params": {
                "minNotional": {"type": "float", "default": 100000, "min": 0, "max": 1e12, "label": "Min notional"},
            },
            "dataNeeds": ["bars", "trades"],
            "capabilities": ["trades"],
            "render": {"mode": "declarative"},
            "limits": {"maxPoints": 400, "maxCells": 2000},
        },
        "source": {
            "compute": {},
            "draw": [
                {"t": "markers", "source": "trades", "minNotional": "minNotional", "sideBy": "side", "maxPoints": 300, "label": "Big prints"},
            ],
        },
    },
    {
        "slug": "orderflow-delta-bars",
        "name": "Delta bars",
        "description": "Buy versus sell trade volume per bar as paired bars in an auxiliary pane.",
        "category": "orderflow",
        "manifest": {
            "id": "orderflow-delta-bars",
            "name": "Delta bars",
            "version": "1.0.0",
            "kind": "pane",
            "description": "Buy and sell traded volume per bar.",
            "params": {},
            "dataNeeds": ["bars", "trades"],
            "capabilities": ["trades"],
            "render": {"mode": "declarative", "paneHeight": 0.2},
        },
        "source": {
            "compute": {},
            "draw": [
                {"t": "bars", "values": "buy", "color": "#22c55e", "label": "Buy"},
                {"t": "bars", "values": "sell", "color": "#ef4444", "label": "Sell", "negative": True},
            ],
        },
    },
]


def catalog() -> dict[str, Any]:
    return {
        "kinds": KINDS,
        "placements": PLACEMENTS,
        "dataNeeds": DATA_NEEDS,
        "capabilities": CAPABILITIES,
        "drawPrimitives": DRAW_PRIMITIVES,
        "expressionFunctions": EXPR_FUNCTIONS,
        "expressionBaseValues": ["open", "high", "low", "close", "volume", "time", "delta", "buy", "sell", "notional", "tradeCount"],
        "expressions": (
            "Each compute entry is a closed expression over base values and earlier computed values. "
            "Use + - * / ( ), numbers, identifiers, and the allow-listed functions; parameters are scalars."
        ),
        "displayList": (
            "draw is an ordered array of commands: line(values,color,width,dashed,label), "
            "histogram(values,upColor,downColor), bars(values,color,negative), markers(source=trades/minNotional/sideBy), "
            "cells, heatmap, rule, zone, text, table, gauge, legend, readout. values may be an array or the name of a base/computed array."
        ),
        "examples": EXAMPLES,
    }
