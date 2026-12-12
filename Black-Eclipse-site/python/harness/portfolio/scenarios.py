"""Pre-registered market-stress scenarios for pre-deployment gating.

A stress test is only a gate if the shocks are chosen *before* you look at your
book. This module fixes the canonical historical/synthetic shocks as named,
deterministic **factor** shock sets, so the same suite runs for every candidate
and cannot be tuned per strategy.

The scenarios are expressed as factor shocks (market, size, value, momentum,
volatility, rates, credit, liquidity) because arbitrary multi-asset books share
factors, not tickers. The caller supplies each position's factor loadings; a
scenario that has no matching loading is still reported (with zero contribution)
so the omission is visible rather than silent. This is not a forecast and not a
replay of real daily returns — it is a fixed set of "what if" shocks.
"""

from __future__ import annotations

import copy
from typing import Any, Mapping, Sequence

__all__ = ["PRE_REGISTERED_SCENARIOS", "pre_registered_scenarios", "run_pre_registered"]

#: Factor-shock log-return-style shocks (a -0.40 factor shock is a 40% drawdown of
#: that factor's return contribution). Values are deliberately round and fixed.
PRE_REGISTERED_SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "gfc-2008",
        "name": "2008 Global Financial Crisis",
        "description": "Equity crash, credit dislocation, vol spike, flight to quality.",
        "factorShocks": {
            "market": -0.40, "size": -0.12, "value": -0.15, "momentum": 0.03,
            "volatility": 0.60, "rates": -0.05, "credit": -0.30, "liquidity": -0.35,
        },
    },
    {
        "id": "covid-2020",
        "name": "March 2020 COVID crash",
        "description": "Fastest bear market on record; liquidity air-pocket and vol shock.",
        "factorShocks": {
            "market": -0.34, "size": -0.08, "value": -0.10, "momentum": -0.10,
            "volatility": 0.80, "rates": -0.10, "credit": -0.25, "liquidity": -0.45,
        },
    },
    {
        "id": "rates-2022",
        "name": "2022 rate shock",
        "description": "Inflation-driven repricing: rates up, long-duration growth de-rated.",
        "factorShocks": {
            "market": -0.18, "growth": -0.28, "value": 0.06, "momentum": 0.02,
            "volatility": 0.25, "rates": -0.22, "credit": -0.08, "liquidity": -0.10,
        },
    },
    {
        "id": "liquidity-freeze",
        "name": "Vol spike / liquidity freeze",
        "description": "Synthetic de-risking shock: correlations to one, spreads blow out.",
        "factorShocks": {
            "market": -0.12, "size": -0.06, "volatility": 1.00,
            "credit": -0.18, "liquidity": -0.60,
        },
    },
]


def pre_registered_scenarios() -> list[dict[str, Any]]:
    """A deep copy, so a caller can annotate results without mutating the suite."""
    return copy.deepcopy(PRE_REGISTERED_SCENARIOS)


def run_pre_registered(
    weights: Mapping[str, float],
    loadings: Mapping[str, Mapping[str, float]],
    *,
    only: Sequence[str] | None = None,
) -> dict[str, Any]:
    """Run the fixed suite against ``weights`` using per-symbol factor ``loadings``.

    ``loadings[symbol][factor]`` is that position's beta to the factor. The caller
    owns the mapping; a factor absent from a symbol contributes nothing and the
    scenario's ``missingFactors`` lists factors with no loading on any held name.
    """
    from .risk_engine import stress_test  # noqa: PLC0415 - local import avoids a cycle

    held = [s for s, w in weights.items() if float(w) != 0.0]
    scenarios = []
    for scenario in pre_registered_scenarios():
        if only and scenario["id"] not in only:
            continue
        shocks = scenario["factorShocks"]
        used = {f for s in held for f in (loadings.get(s) or {}) if f in shocks}
        scenarios.append({
            "type": "hypothetical_factor",
            "name": scenario["name"],
            "scenarioId": scenario["id"],
            "description": scenario["description"],
            "loadings": {s: dict(loadings.get(s) or {}) for s in held},
            "factorShocks": dict(shocks),
            "missingFactors": sorted(set(shocks) - used),
        })
    result = stress_test(dict(weights), scenarios=[
        {k: v for k, v in s.items() if k in
         ("type", "name", "loadings", "factorShocks")}
        for s in scenarios
    ])
    # Re-attach the descriptive metadata the stress engine does not carry.
    for out, meta in zip(result["scenarios"], scenarios):
        out["scenarioId"] = meta["scenarioId"]
        out["description"] = meta["description"]
        out["missingFactors"] = meta["missingFactors"]
    result["suite"] = "pre_registered"
    result["nScenarios"] = len(scenarios)
    return result
