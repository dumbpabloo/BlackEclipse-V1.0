"""Deterministic Options Lab analytics built on `quant.options` / `vol_surface`.

Every number is computed in Python from supplied inputs; labels distinguish
observed quotes from model values. Surface interpolation is bounded by the
observed strike range — anything outside is refused, never extrapolated.
"""

from __future__ import annotations

import math
from typing import Any, Optional, Sequence

import numpy as np

from ..market.greeks import DEFAULT_RISK_FREE, black_scholes
from ..quant.options import analyze_option_strategy
from ..quant.vol_surface import fit_surface, sabr_iv, svi_iv


class OptionsLabError(ValueError):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message}


def _num(value: Any, name: str, *, positive: bool = False) -> float:
    if isinstance(value, bool) or value is None or value == "":
        raise OptionsLabError("INVALID_INPUT", f"{name} must be a number")
    try:
        out = float(value)
    except (TypeError, ValueError) as exc:
        raise OptionsLabError("INVALID_INPUT", f"{name} must be a number") from exc
    if not math.isfinite(out):
        raise OptionsLabError("INVALID_INPUT", f"{name} must be finite")
    if positive and out <= 0:
        raise OptionsLabError("INVALID_INPUT", f"{name} must be positive")
    return out


def validate_legs(legs: Any) -> list[dict[str, Any]]:
    """Validate and normalise option legs for storage and analytics."""
    if not isinstance(legs, list) or not legs:
        raise OptionsLabError("INVALID_LEGS", "legs must be a non-empty array")
    clean: list[dict[str, Any]] = []
    for i, raw in enumerate(legs):
        if not isinstance(raw, dict):
            raise OptionsLabError("INVALID_LEGS", f"leg #{i} must be an object")
        otype = str(raw.get("type") or raw.get("optionType") or "").strip().lower()
        if otype[:1] not in ("c", "p"):
            raise OptionsLabError("INVALID_LEGS", f"leg #{i} needs type call/put")
        strike = _num(raw.get("strike"), f"legs[{i}].strike", positive=True)
        premium_raw = raw.get("premium", raw.get("price"))
        premium = _num(0 if premium_raw is None else premium_raw,
                       f"legs[{i}].premium")
        if premium < 0:
            raise OptionsLabError("INVALID_LEGS", f"leg #{i} premium cannot be negative")
        qty_raw = raw.get("quantity", raw.get("qty"))
        action = str(raw.get("action") or "").strip().lower()
        if qty_raw is None:
            qty = 1.0
        else:
            qty = _num(qty_raw, f"legs[{i}].quantity")
        if action == "sell":
            qty = -abs(qty)
        elif action == "buy":
            qty = abs(qty)
        if qty == 0:
            raise OptionsLabError("INVALID_LEGS", f"leg #{i} needs a non-zero quantity")
        multiplier = _num(raw.get("multiplier", 100.0), f"legs[{i}].multiplier",
                          positive=True)
        leg: dict[str, Any] = {
            "type": "call" if otype[0] == "c" else "put",
            "strike": strike, "quantity": qty, "premium": premium,
            "multiplier": multiplier,
        }
        if raw.get("iv") is not None:
            leg["iv"] = _num(raw["iv"], f"legs[{i}].iv", positive=True)
        if raw.get("expiry") is not None:
            leg["expiry"] = str(raw["expiry"])
        clean.append(leg)
    return clean


def analyze_strategy(legs: Sequence[dict[str, Any]], *, spot_min: float,
                     spot_max: float, points: int = 201,
                     valuation_spot: Optional[float] = None,
                     time_to_expiry: Optional[float] = None,
                     iv: Optional[float] = None,
                     risk_free: float = DEFAULT_RISK_FREE) -> dict[str, Any]:
    clean = validate_legs(list(legs))
    smin = _num(spot_min, "spotMin", positive=True)
    smax = _num(spot_max, "spotMax", positive=True)
    if smax <= smin:
        raise OptionsLabError("INVALID_RANGE", "spotMax must be greater than spotMin")
    result = analyze_option_strategy(
        clean, spot_min=smin, spot_max=smax, points=points,
        valuation_spot=(_num(valuation_spot, "valuationSpot", positive=True)
                        if valuation_spot is not None else None),
        time_to_expiry=(_num(time_to_expiry, "timeToExpiry", positive=True)
                        if time_to_expiry is not None else None),
        iv=(_num(iv, "iv", positive=True) if iv is not None else None),
        risk_free=_num(risk_free, "riskFree"),
    )
    result["legs"] = clean
    result["labels"] = {"payoffCurve": "computed", "netGreeks": "computed",
                        "netPremium": "computed"}
    result["mode"] = "options_lab"
    return result


def _intrinsic(otype: str, spot: float, strike: float) -> float:
    return max(spot - strike, 0.0) if otype == "call" else max(strike - spot, 0.0)


def payoff_iv_grid(legs: Sequence[dict[str, Any]], *, spot_min: float, spot_max: float,
                   spot_points: int = 41, iv_min: float = 0.05, iv_max: float = 1.0,
                   iv_points: int = 9, time_to_expiry: float,
                   valuation_spot: Optional[float] = None,
                   risk_free: float = DEFAULT_RISK_FREE) -> dict[str, Any]:
    """Theoretical P&L grid over spot x IV (model-computed, not observed).

    At each (spot, iv) the model value of every leg is Black-Scholes at
    `time_to_expiry`, minus the net premium paid at inception. Expiry payoff is
    returned separately for comparison.
    """
    clean = validate_legs(list(legs))
    smin = _num(spot_min, "spotMin", positive=True)
    smax = _num(spot_max, "spotMax", positive=True)
    if smax <= smin:
        raise OptionsLabError("INVALID_RANGE", "spotMax must be greater than spotMin")
    tte = _num(time_to_expiry, "timeToExpiry", positive=True)
    imin = _num(iv_min, "ivMin", positive=True)
    imax = _num(iv_max, "ivMax", positive=True)
    if imax < imin:
        raise OptionsLabError("INVALID_RANGE", "ivMax must be >= ivMin")
    sp = max(3, min(int(spot_points), 201))
    ip = max(2, min(int(iv_points), 41))
    rf = _num(risk_free, "riskFree")
    spots = [smin + (smax - smin) * i / (sp - 1) for i in range(sp)]
    ivs = [imin + (imax - imin) * i / (ip - 1) if ip > 1 else imin for i in range(ip)]
    net_premium = sum(l["quantity"] * l["premium"] * l["multiplier"] for l in clean)

    def value_at(spot: float, iv: float) -> float:
        total = -net_premium
        for leg in clean:
            g = black_scholes(option_type=leg["type"], spot=spot, strike=leg["strike"],
                              time_to_expiry=tte, iv=iv, risk_free=rf)
            if g is None:
                raise OptionsLabError("INVALID_INPUT", "unusable option inputs")
            total += leg["quantity"] * leg["multiplier"] * g["price"]
        return round(total, 6)

    values = [[value_at(s, v) for s in spots] for v in ivs]
    expiry = []
    for s in spots:
        total = -net_premium + sum(
            l["quantity"] * l["multiplier"] * _intrinsic(l["type"], s, l["strike"])
            for l in clean)
        expiry.append(round(total, 6))
    return {
        "available": True,
        "spots": [round(s, 6) for s in spots],
        "ivs": [round(v, 6) for v in ivs],
        "values": values,
        "expiryPnl": expiry,
        "netPremium": round(net_premium, 6),
        "timeToExpiry": tte,
        "riskFree": rf,
        "labels": {"values": "computed", "expiryPnl": "computed",
                   "observed": False},
        "model": "black-scholes",
        "assumptions": ["European exercise", "constant rate and IV per grid cell"],
    }


def compare_strategies(strategies: Sequence[dict[str, Any]], *, spot_min: float,
                       spot_max: float, spot_points: int = 41,
                       iv_min: float = 0.05, iv_max: float = 1.0,
                       iv_points: int = 9, time_to_expiry: float,
                       valuation_spot: Optional[float] = None,
                       risk_free: float = DEFAULT_RISK_FREE) -> dict[str, Any]:
    """Compare 2+ saved strategies on identical spot and IV grids."""
    if len(strategies) < 2:
        raise OptionsLabError("COMPARE_REQUIRES_TWO",
                              "comparison needs at least two saved strategies")
    smin = _num(spot_min, "spotMin", positive=True)
    smax = _num(spot_max, "spotMax", positive=True)
    tte = _num(time_to_expiry, "timeToExpiry", positive=True)
    mid_iv = 0.5 * (_num(iv_min, "ivMin", positive=True) + _num(iv_max, "ivMax", positive=True))
    vspot = (_num(valuation_spot, "valuationSpot", positive=True)
             if valuation_spot is not None else 0.5 * (smin + smax))
    rows: list[dict[str, Any]] = []
    cells: list[dict[str, Any]] = []
    shared_spots: Optional[list[float]] = None
    shared_ivs: Optional[list[float]] = None
    for strategy in strategies:
        legs = validate_legs(strategy.get("legs"))
        grid = payoff_iv_grid(
            legs, spot_min=smin, spot_max=smax, spot_points=spot_points,
            iv_min=iv_min, iv_max=iv_max, iv_points=iv_points,
            time_to_expiry=tte, valuation_spot=vspot, risk_free=risk_free)
        if shared_spots is None:
            shared_spots, shared_ivs = grid["spots"], grid["ivs"]
        analysis = analyze_strategy(
            legs, spot_min=smin, spot_max=smax, points=max(3, min(int(spot_points), 201)),
            valuation_spot=vspot, time_to_expiry=tte, iv=mid_iv, risk_free=risk_free)
        rows.append({
            "strategyId": strategy.get("strategyId") or strategy.get("id"),
            "name": strategy.get("name"),
            "underlying": strategy.get("underlying"),
            "netPremium": analysis["netPremium"],
            "breakEvens": analysis["breakEvens"],
            "maxProfit": analysis["maxProfit"],
            "maxLoss": analysis["maxLoss"],
            "bounded": analysis["bounded"],
            "netGreeks": analysis.get("netGreeks"),
        })
        cells.append({
            "strategyId": strategy.get("strategyId") or strategy.get("id"),
            "name": strategy.get("name"),
            "values": grid["values"],
            "expiryPnl": grid["expiryPnl"],
        })
    return {
        "available": True,
        "spots": shared_spots,
        "ivs": shared_ivs,
        "strategies": rows,
        "grids": cells,
        "sharedInputs": {"spotMin": smin, "spotMax": smax, "spotPoints": spot_points,
                         "ivMin": iv_min, "ivMax": iv_max, "ivPoints": iv_points,
                         "timeToExpiry": tte, "valuationSpot": vspot,
                         "riskFree": risk_free},
        "labels": {"values": "computed", "observed": False},
        "mode": "options_lab",
    }


def surface_view(slices: Sequence[dict[str, Any]], *, model: str = "svi",
                 grid_points: Optional[Sequence[float]] = None) -> dict[str, Any]:
    """Fit vol surface slices and label observed vs interpolated points.

    Interpolation is only produced strictly inside the observed strike range;
    requested strikes outside are returned with `iv: null` and
    `label: "extrapolation_refused"`.
    """
    if model not in ("svi", "sabr"):
        raise OptionsLabError("INVALID_MODEL", "model must be svi or sabr")
    if not isinstance(slices, list) or not slices:
        raise OptionsLabError("INVALID_SLICES", "slices must be a non-empty array")
    clean_slices: list[dict[str, Any]] = []
    for i, entry in enumerate(slices):
        if not isinstance(entry, dict):
            raise OptionsLabError("INVALID_SLICES", f"slice #{i} must be an object")
        points = entry.get("points")
        if not isinstance(points, list) or not points:
            raise OptionsLabError("INVALID_SLICES",
                                  f"slice #{i} needs strike/iv points")
        norm_points = []
        for j, p in enumerate(points):
            if not isinstance(p, dict):
                raise OptionsLabError("INVALID_SLICES", "point must be an object")
            norm_points.append({
                "strike": _num(p.get("strike"), f"slices[{i}].points[{j}].strike", positive=True),
                "iv": _num(p.get("iv"), f"slices[{i}].points[{j}].iv", positive=True),
            })
        clean_slices.append({
            "forward": _num(entry.get("forward"), f"slices[{i}].forward", positive=True),
            "timeToExpiry": _num(entry.get("timeToExpiry"),
                                 f"slices[{i}].timeToExpiry", positive=True),
            "points": norm_points,
            **({"beta": _num(entry.get("beta", 0.5), "beta")}
               if entry.get("beta") is not None else {}),
        })
    fit = fit_surface(clean_slices, model=model)
    out_slices: list[dict[str, Any]] = []
    for i, (src, fitted) in enumerate(zip(clean_slices, fit["slices"])):
        observed = [{"strike": p["strike"], "iv": p["iv"],
                     "label": "observed", "observed": True}
                    for p in sorted(src["points"], key=lambda p: p["strike"])]
        observed_strikes = [p["strike"] for p in observed]
        lo, hi = min(observed_strikes), max(observed_strikes)
        requested = (list(grid_points) if grid_points is not None
                     else [lo + (hi - lo) * k / 8 for k in range(1, 8)])
        interpolated: list[dict[str, Any]] = []
        refused: list[dict[str, Any]] = []
        if fitted.get("available") and observed_strikes:
            params = fitted.get("params") or {}
            for raw in requested:
                strike = float(raw)
                if strike < lo or strike > hi:
                    refused.append({"strike": round(strike, 6), "iv": None,
                                    "label": "extrapolation_refused",
                                    "observed": False})
                    continue
                if model == "svi":
                    k = np.array([math.log(strike / src["forward"])], dtype=float)
                    iv = float(svi_iv(
                        k, params["a"], params["b"], params["rho"],
                        params["m"], params["sigma"], src["timeToExpiry"])[0])
                else:
                    iv = float(sabr_iv(
                        src["forward"], np.array([strike], dtype=float),
                        src["timeToExpiry"], params["alpha"], params["beta"],
                        params["rho"], params["nu"])[0])
                interpolated.append({"strike": round(strike, 6),
                                     "iv": round(max(0.0, iv), 8),
                                     "label": "interpolated", "observed": False})
        out_slices.append({
            "slice": i, "available": bool(fitted.get("available")),
            "model": fitted.get("model"), "rmse": fitted.get("rmse"),
            "nPoints": fitted.get("nPoints"), "params": fitted.get("params"),
            "reason": fitted.get("reason"),
            "strikeRange": [lo, hi],
            "observed": observed,
            "interpolated": interpolated,
            "refused": refused,
            "extrapolation": "refused",
        })
    return {
        "available": bool(fit["available"]),
        "model": model,
        "slices": out_slices,
        "nSlices": len(out_slices),
        "labels": {"observed": "provider-supplied quote",
                   "interpolated": "model-computed inside observed strike range",
                   "refused": "outside observed range; no extrapolation"},
        "note": fit.get("note"),
    }


__all__ = [
    "OptionsLabError", "analyze_strategy", "compare_strategies",
    "payoff_iv_grid", "surface_view", "validate_legs",
]
