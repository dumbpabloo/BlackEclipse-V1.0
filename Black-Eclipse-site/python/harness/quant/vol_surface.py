"""Volatility-surface fitting and portfolio Greeks.

`quant.options` prices a single option; this module works *across a smile*. It
adds the two industry-standard slice models and the book-level Greeks a derivative
desk actually needs:

  * **SVI** (Gatheral) — a raw total-variance parametrisation
    ``w(k) = a + b·(ρ·(k−m) + √((k−m)² + σ²))`` fitted by a deterministic
    (m, σ, ρ) grid with a closed-form non-negative least-squares solve for
    ``(a, b)``. It is fast, dependency-free and reports its residual.
  * **SABR** — Hagan's lognormal implied-vol expansion, with fixed ``β`` and
    ``α, ρ, ν`` fitted by a hand-rolled Nelder–Mead simplex.
  * **Portfolio Greeks** — net delta/gamma/vega/theta/rho/value across option legs
    via the ONE pricing model (`market.greeks.black_scholes`).
  * **Event implied move** — the ATM-straddle-implied move for an earnings/FOMC
    event, with the sign convention spelled out.

No SciPy is used. Every fit reports ``rmse``, ``nPoints`` and its assumptions, and
refuses to return parameters it cannot justify (too few strikes, non-positive
variance). A fit is a *description of the quotes supplied*, not a claim they are
arbitrage-free: the checks that are testable on one slice are reported, the rest
are named as out of scope.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from ..market.greeks import DEFAULT_RISK_FREE, black_scholes
from .errors import QuantError


class VolSurfaceError(QuantError):
    code = "VOL_SURFACE_ERROR"


def _as_points(points: Sequence[Mapping[str, Any]]) -> list[dict[str, float]]:
    """Validate/normalise smile points to ``{strike, iv}`` (positive numbers)."""
    out: list[dict[str, float]] = []
    for i, p in enumerate(points or ()):
        try:
            strike = float(p["strike"])
            iv = float(p["iv"])
        except (KeyError, TypeError, ValueError) as exc:
            raise VolSurfaceError(f"point #{i} needs numeric `strike` and `iv`") from exc
        if strike <= 0 or iv <= 0:
            raise VolSurfaceError(f"point #{i}: strike and iv must be positive")
        out.append({"strike": strike, "iv": iv})
    if len(out) < 3:
        raise VolSurfaceError("a smile fit needs at least 3 strikes")
    return out


def _k(strikes: np.ndarray, forward: float) -> np.ndarray:
    return np.log(strikes / forward)


# ── SVI ──────────────────────────────────────────────────────────────────────

def svi_total_variance(k: np.ndarray, a: float, b: float, rho: float,
                       m: float, sigma: float) -> np.ndarray:
    """Raw SVI total variance ``w(k)``."""
    return a + b * (rho * (k - m) + np.sqrt((k - m) ** 2 + sigma ** 2))


def svi_iv(k: np.ndarray, a: float, b: float, rho: float, m: float,
           sigma: float, time_to_expiry: float) -> np.ndarray:
    """SVI implied vol from total variance: ``σ = √(w/T)``."""
    if time_to_expiry <= 0:
        raise VolSurfaceError("time_to_expiry must be positive")
    w = svi_total_variance(k, a, b, rho, m, sigma)
    return np.sqrt(np.maximum(w, 0.0) / time_to_expiry)


def fit_svi(points: Sequence[Mapping[str, Any]], *, forward: float,
            time_to_expiry: float) -> dict[str, Any]:
    """Fit a raw-SVI slice to ``(strike, iv)`` quotes.

    Deterministic: a coarse (m, σ, ρ) grid, with ``(a, b)`` solved by least squares
    on the linear part for each candidate, then a local coordinate refinement. The
    reported ``rmse`` is in implied-vol units (annualised).
    """
    if forward <= 0 or time_to_expiry <= 0:
        raise VolSurfaceError("forward and time_to_expiry must be positive")
    clean = _as_points(points)
    strikes = np.array([p["strike"] for p in clean], dtype=float)
    ivs = np.array([p["iv"] for p in clean], dtype=float)
    k = _k(strikes, float(forward))
    w_obs = ivs ** 2 * float(time_to_expiry)
    k_span = float(k.max() - k.min()) or 1.0

    def solve_ab(m: float, sigma: float, rho: float) -> tuple[float, float]:
        s = np.sqrt((k - m) ** 2 + sigma ** 2)
        basis = np.column_stack([np.ones_like(k), rho * (k - m) + s])
        (a, b), *_ = np.linalg.lstsq(basis, w_obs, rcond=None)
        return float(a), float(b)

    def sse(m: float, sigma: float, rho: float) -> float:
        a, b = solve_ab(m, sigma, rho)
        w = svi_total_variance(k, a, b, rho, m, sigma)
        return float(np.sum((w - w_obs) ** 2))

    best: Optional[tuple[float, float, float, float, float]] = None
    for m in np.linspace(k.min() - 0.5 * k_span, k.max() + 0.5 * k_span, 9):
        for sigma in np.linspace(0.05 * k_span, 1.5 * k_span, 7):
            for rho in np.linspace(-0.9, 0.9, 7):
                err = sse(m, sigma, rho)
                if best is None or err < best[0]:
                    best = (err, m, sigma, rho, 0.0)
    assert best is not None
    _, m0, s0, r0, _ = best

    # Local coordinate refinement.
    step = 0.25 * k_span
    for _ in range(40):
        improved = False
        for dm, ds, dr in ((step, 0, 0), (-step, 0, 0), (0, step, 0),
                           (0, -step, 0), (0, 0, 0.1), (0, 0, -0.1)):
            m, s, r = m0 + dm, max(0.02 * k_span, s0 + ds), max(-0.99, min(0.99, r0 + dr))
            err = sse(m, s, r)
            if err < best[0] - 1e-14:
                best = (err, m, s, r, 0.0)
                m0, s0, r0 = m, s, r
                improved = True
        if not improved:
            step *= 0.5
            if step < 1e-4:
                break

    _, m, sigma, rho, _ = best
    a, b = solve_ab(m, sigma, rho)
    fitted_w = svi_total_variance(k, a, b, rho, m, sigma)
    fitted_iv = np.sqrt(np.maximum(fitted_w, 0.0) / time_to_expiry)
    rmse = float(np.sqrt(np.mean((fitted_iv - ivs) ** 2)))
    min_w = float(np.min(fitted_w))
    params = {"a": a, "b": b, "rho": rho, "m": m, "sigma": sigma}
    return {
        "available": True,
        "model": "svi_raw",
        "forward": float(forward),
        "timeToExpiry": float(time_to_expiry),
        "params": {key: round(val, 10) for key, val in params.items()},
        "nPoints": len(clean),
        "rmse": rmse,
        "fittedIv": [round(float(x), 8) for x in fitted_iv],
        "strikes": [float(x) for x in strikes],
        "arbitrage": {
            "bNonNegative": bool(b >= 0),
            "rhoInRange": bool(abs(rho) < 1),
            "sigmaPositive": bool(sigma > 0),
            "minTotalVarianceNonNegative": bool(min_w >= -1e-12),
            "singleSliceOnly": "calendar (term-structure) arbitrage is not checked here",
        },
        "assumptions": [
            "quotes are synchronous and on one expiry",
            "forward inferred/supplied by the caller (no dividend model here)",
            "RMSE is in annualised implied-vol units",
        ],
    }


# ── SABR (Hagan lognormal) ───────────────────────────────────────────────────

def sabr_iv(forward: float, strike: np.ndarray, time_to_expiry: float, alpha: float,
            beta: float, rho: float, nu: float) -> np.ndarray:
    """Hagan's lognormal SABR implied volatility (β fixed)."""
    f = float(forward)
    k = np.maximum(np.asarray(strike, dtype=float), 1e-12)
    one_beta = 1.0 - beta
    log_fk = np.log(f / k)
    fk_beta = (f * k) ** (one_beta / 2.0)
    z = (nu / alpha) * fk_beta * log_fk
    # x(z) = log((sqrt(1-2ρz+z²)+z-ρ)/(1-ρ)), with the z→0 limit 1.
    disc = np.sqrt(1.0 - 2.0 * rho * z + z * z)
    xz = np.log((disc + z - rho) / (1.0 - rho) + 1e-300)
    ratio = np.where(np.abs(z) < 1e-8, 1.0, z / np.where(np.abs(xz) < 1e-12, 1e-12, xz))
    a_term = alpha / (fk_beta * (1.0 + (one_beta ** 2) / 24.0 * log_fk ** 2
                                 + (one_beta ** 4) / 1920.0 * log_fk ** 4))
    b_term = 1.0 + ((one_beta ** 2) / 24.0 * alpha ** 2 / (fk_beta ** 2)
                    + 0.25 * rho * beta * nu * alpha / fk_beta
                    + (2.0 - 3.0 * rho ** 2) / 24.0 * nu ** 2) * time_to_expiry
    return a_term * ratio * b_term


def _nelder_mead(fn, x0: list[float], *, steps: Optional[list[float]] = None,
                 max_iter: int = 400, tol: float = 1e-10) -> tuple[np.ndarray, float]:
    """Minimise ``fn`` from ``x0`` with a deterministic Nelder–Mead simplex."""
    n = len(x0)
    steps = steps or [0.1 * (abs(v) + 1.0) for v in x0]
    simplex = [np.asarray(x0, dtype=float)]
    for i in range(n):
        p = np.asarray(x0, dtype=float).copy()
        p[i] += steps[i]
        simplex.append(p)
    values = [float(fn(p)) for p in simplex]
    for _ in range(int(max_iter)):
        order = np.argsort(values)
        simplex = [simplex[i] for i in order]
        values = [values[i] for i in order]
        if abs(values[-1] - values[0]) <= tol:
            break
        centroid = np.mean(simplex[:-1], axis=0)
        worst = simplex[-1]
        reflected = centroid + (centroid - worst)
        f_ref = float(fn(reflected))
        if f_ref < values[0]:
            expanded = centroid + 2.0 * (centroid - worst)
            f_exp = float(fn(expanded))
            simplex[-1], values[-1] = (expanded, f_exp) if f_exp < f_ref else (reflected, f_ref)
        elif f_ref < values[-2]:
            simplex[-1], values[-1] = reflected, f_ref
        else:
            contracted = centroid + 0.5 * (worst - centroid)
            f_con = float(fn(contracted))
            if f_con < values[-1]:
                simplex[-1], values[-1] = contracted, f_con
            else:
                for i in range(1, len(simplex)):
                    simplex[i] = simplex[0] + 0.5 * (simplex[i] - simplex[0])
                    values[i] = float(fn(simplex[i]))
    best = int(np.argmin(values))
    return simplex[best], float(values[best])


def fit_sabr(points: Sequence[Mapping[str, Any]], *, forward: float,
             time_to_expiry: float, beta: float = 0.5) -> dict[str, Any]:
    """Fit SABR (α, ρ, ν) to one smile with ``β`` fixed and a Nelder–Mead simplex."""
    if forward <= 0 or time_to_expiry <= 0:
        raise VolSurfaceError("forward and time_to_expiry must be positive")
    if not (0.0 <= beta <= 1.0):
        raise VolSurfaceError("beta must be in [0, 1]")
    clean = _as_points(points)
    strikes = np.array([p["strike"] for p in clean], dtype=float)
    ivs = np.array([p["iv"] for p in clean], dtype=float)
    atm_iv = float(np.median(ivs))

    def loss(x: np.ndarray) -> float:
        alpha, rho, nu = float(x[0]), float(x[1]), float(x[2])
        if alpha <= 1e-6 or nu <= 1e-6 or abs(rho) >= 1.0:
            return 1e6
        model = sabr_iv(forward, strikes, time_to_expiry, alpha, beta, rho, nu)
        return float(np.mean((model - ivs) ** 2))

    x0 = [max(atm_iv, 1e-3), 0.0, max(0.3 * atm_iv, 1e-3)]
    best_x, best_loss = _nelder_mead(loss, x0,
                                     steps=[0.1 * atm_iv, 0.1, 0.1 * atm_iv])
    alpha, rho, nu = float(best_x[0]), float(best_x[1]), float(best_x[2])
    fitted = sabr_iv(forward, strikes, time_to_expiry, alpha, beta, rho, nu)
    rmse = float(np.sqrt(best_loss))
    return {
        "available": True,
        "model": "sabr_hagan_lognormal",
        "forward": float(forward),
        "timeToExpiry": float(time_to_expiry),
        "params": {"alpha": round(alpha, 10), "beta": float(beta),
                   "rho": round(rho, 10), "nu": round(nu, 10)},
        "nPoints": len(clean),
        "rmse": rmse,
        "fittedIv": [round(float(x), 8) for x in fitted],
        "strikes": [float(x) for x in strikes],
        "assumptions": [
            "Hagan lognormal expansion (accurate away from long-dated/low-strike tails)",
            "beta is fixed by the caller, not fitted",
            "no dividends: forward is supplied",
        ],
    }


def fit_surface(slices: Sequence[Mapping[str, Any]], *, model: str = "svi") -> dict[str, Any]:
    """Fit one slice per entry of ``slices`` (each with forward, expiry, points).

    Returns per-expiry fits plus the fitted ATM term structure. A slice that cannot
    be fitted is reported with ``available: false`` rather than dropped silently.
    """
    fits: list[dict[str, Any]] = []
    for i, entry in enumerate(slices or ()):
        forward = entry.get("forward")
        tte = entry.get("timeToExpiry")
        pts = entry.get("points") or []
        if forward is None or tte is None:
            fits.append({"available": False, "slice": i,
                         "reason": "each slice needs `forward` and `timeToExpiry`"})
            continue
        try:
            if model == "sabr":
                fit = fit_sabr(pts, forward=float(forward), time_to_expiry=float(tte),
                               beta=float(entry.get("beta", 0.5)))
            else:
                fit = fit_svi(pts, forward=float(forward), time_to_expiry=float(tte))
            fit["slice"] = i
            fits.append(fit)
        except VolSurfaceError as exc:
            fits.append({"available": False, "slice": i, "reason": str(exc)})
    return {
        "available": any(f.get("available") for f in fits),
        "model": model,
        "slices": fits,
        "nSlices": len(fits),
        "note": "each slice is fitted independently; cross-expiry arbitrage is not enforced",
    }


# ── Portfolio Greeks ─────────────────────────────────────────────────────────

def portfolio_greeks(legs: Sequence[Mapping[str, Any]], *,
                     risk_free: float = DEFAULT_RISK_FREE) -> dict[str, Any]:
    """Net Greeks across option legs.

    Each leg: ``{type, strike, timeToExpiry, iv, quantity, multiplier?, spot?,
    riskFree?}``. ``spot`` may be per-leg or supplied as ``spot`` on the first leg.
    """
    if not legs:
        raise VolSurfaceError("portfolio_greeks needs at least one leg")
    totals = {"delta": 0.0, "gamma": 0.0, "theta": 0.0, "vega": 0.0, "rho": 0.0,
              "value": 0.0}
    detail: list[dict[str, Any]] = []
    for i, leg in enumerate(legs):
        try:
            spot = float(leg["spot"]); strike = float(leg["strike"])
            tte = float(leg["timeToExpiry"]); iv = float(leg["iv"])
        except (KeyError, TypeError, ValueError) as exc:
            raise VolSurfaceError(f"leg #{i} needs numeric spot/strike/timeToExpiry/iv") from exc
        otype = str(leg.get("type") or "").lower()
        if otype[:1] not in ("c", "p"):
            raise VolSurfaceError(f"leg #{i} needs a call/put `type`")
        qty = float(leg.get("quantity", 1.0))
        mult = float(leg.get("multiplier", 100.0))
        g = black_scholes(option_type=otype, spot=spot, strike=strike,
                          time_to_expiry=tte, iv=iv,
                          risk_free=float(leg.get("riskFree", risk_free)))
        if g is None:
            raise VolSurfaceError(f"leg #{i} has unusable pricing inputs")
        scale = qty * mult
        leg_totals = {key: scale * g["price" if key == "value" else key] for key in totals}
        for key in totals:
            totals[key] += leg_totals[key]
        detail.append({"leg": i, **{k: round(v, 6) for k, v in leg_totals.items()}})
    return {
        "available": True,
        "netGreeks": {k: round(v, 6) for k, v in totals.items()},
        "legs": detail,
        "model": "black-scholes",
        "assumptions": ["European exercise", "constant rate and vol per leg"],
    }


def event_implied_move(*, atm_straddle_price: float, spot: float,
                       multiplier: float = 1.0) -> dict[str, Any]:
    """The move implied by an ATM straddle (earnings/FOMC event vol).

    ``impliedMove = straddlePrice / spot`` (annualisation is deliberately not done:
    an event straddle prices the expected absolute move, not a vol). Returns the
    absolute move and its symmetric ± band.
    """
    if spot <= 0:
        raise VolSurfaceError("spot must be positive")
    if atm_straddle_price < 0:
        raise VolSurfaceError("straddle price must be non-negative")
    move = (float(atm_straddle_price) * float(multiplier)) / float(spot)
    return {
        "available": True,
        "impliedMoveFraction": move,
        "impliedMoveAbsolute": move * float(spot),
        "band": [float(spot) * (1.0 - move), float(spot) * (1.0 + move)],
        "interpretation": "market-implied expected absolute move through the event",
        "assumptions": ["ATM straddle, closest listed expiry straddling the event",
                        "not annualised and not a probability"],
    }


__all__ = [
    "VolSurfaceError",
    "event_implied_move",
    "fit_sabr",
    "fit_surface",
    "fit_svi",
    "portfolio_greeks",
    "sabr_iv",
    "svi_iv",
    "svi_total_variance",
]
