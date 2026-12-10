"""QuantLib derivatives adapter.

QuantLib is the reference implementation for pricing conventions, so this
adapter refuses to invent one: day count, calendar, curve and dividend yield are
explicit inputs (with conservative defaults), and the result echoes them. A
price with hidden conventions is not defensible.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..errors import computation, invalid, unavailable
from ..validation import choice, integer, number, series
from ..catalog import installed

_DAY_COUNTS = {
    "actual365fixed": "Actual365Fixed",
    "actual360": "Actual360",
    "thirty360": "Thirty360",
}


def _ql() -> Any:
    module, spec, error = installed("quantlib")
    if module is None:
        raise unavailable("quantlib", capability="derivative pricing",
                          group="derivatives", package="QuantLib", reason=error or "")
    return module


def _day_count(ql: Any, name: str) -> Any:
    key = name.strip().lower()
    if key == "thirty360":
        return ql.Thirty360(ql.Thirty360.BondBasis)
    return getattr(ql, _DAY_COUNTS[key])()


def _date(ql: Any, today: Any, years: float) -> Any:
    days = max(1, int(round(years * 365.0)))
    return today + ql.Period(days, ql.Days)


def _common(args: dict[str, Any], *, volatility_required: bool = True) -> dict[str, Any]:
    volatility = args.get("volatility")
    if volatility is None and not volatility_required:
        volatility = 0.2  # only seeds the process for the implied-vol solver
    return {
        "spot": number(args.get("spot"), "spot", minimum=1e-12),
        "strike": number(args.get("strike"), "strike", minimum=1e-12),
        "rate": number(args.get("riskFreeRate", args.get("rate")), "riskFreeRate",
                       minimum=-0.5, maximum=2.0, default=0.0),
        "dividend": number(args.get("dividendYield", args.get("dividend")),
                           "dividendYield", minimum=-0.5, maximum=2.0, default=0.0),
        "volatility": number(volatility, "volatility", minimum=1e-6,
                             maximum=10.0),
        "maturity": number(args.get("maturityYears", args.get("maturity")),
                           "maturityYears", minimum=1e-6, maximum=100.0),
        "optionType": choice(args.get("optionType"), "optionType", ("call", "put"),
                             default="call"),
        "dayCount": choice(args.get("dayCount"), "dayCount", tuple(_DAY_COUNTS),
                           default="actual365fixed"),
    }


def _payoff(ql: Any, kind: str, strike: float) -> Any:
    return ql.PlainVanillaPayoff(ql.Option.Call if kind == "call" else ql.Option.Put, strike)


def _process(ql: Any, today: Any, c: dict[str, Any]) -> Any:
    dc = _day_count(ql, c["dayCount"])
    spot = ql.QuoteHandle(ql.SimpleQuote(c["spot"]))
    curve = ql.YieldTermStructureHandle(ql.FlatForward(today, c["rate"], dc))
    dividend = ql.YieldTermStructureHandle(ql.FlatForward(today, c["dividend"], dc))
    vol = ql.BlackVolTermStructureHandle(
        ql.BlackConstantVol(today, ql.NullCalendar(), c["volatility"], dc)
    )
    return ql.BlackScholesMertonProcess(spot, dividend, curve, vol)


def _greeks(option: Any) -> dict[str, Any]:
    def safe(name: str) -> Any:
        try:
            value = float(getattr(option, name)())
            return value if np.isfinite(value) else None
        except Exception:  # noqa: BLE001 - not every engine reports every Greek
            return None

    return {
        "delta": safe("delta"),
        "gamma": safe("gamma"),
        "vega": safe("vega"),
        "theta": safe("theta"),
        "rho": safe("rho"),
    }


def price(args: dict[str, Any]) -> dict[str, Any]:
    ql = _ql()
    c = _common(args)
    style = choice(args.get("style"), "style", ("european", "american"), default="european")
    today = ql.Date.todaysDate()
    ql.Settings.instance().evaluationDate = today
    maturity = _date(ql, today, c["maturity"])
    process = _process(ql, today, c)
    if style == "american":
        steps = integer(args.get("steps"), "steps", minimum=10, maximum=5000, default=200)
        exercise = ql.AmericanExercise(today, maturity)
        option = ql.VanillaOption(_payoff(ql, c["optionType"], c["strike"]), exercise)
        option.setPricingEngine(ql.BinomialVanillaEngine(process, "crr", steps))
        engine = f"BinomialVanillaEngine(crr, steps={steps})"
    else:
        option = ql.VanillaOption(_payoff(ql, c["optionType"], c["strike"]),
                                  ql.EuropeanExercise(maturity))
        option.setPricingEngine(ql.AnalyticEuropeanEngine(process))
        engine = "AnalyticEuropeanEngine (Black-Scholes-Merton)"
    try:
        npv = float(option.NPV())
    except Exception as exc:  # noqa: BLE001
        raise computation(f"QuantLib could not price the option: {exc}") from None

    return {
        "library": f"QuantLib {getattr(ql, '__version__', 'unknown')}",
        "operation": "price",
        "result": {
            "price": npv,
            "style": style,
            "engine": engine,
            "greeks": _greeks(option),
            "inputs": {
                "spot": c["spot"], "strike": c["strike"],
                "riskFreeRate": c["rate"], "dividendYield": c["dividend"],
                "volatility": c["volatility"], "maturityYears": c["maturity"],
                "optionType": c["optionType"], "dayCount": c["dayCount"],
            },
        },
        "assumptions": [
            f"{style.capitalize()} exercise, {c['optionType']}, constant volatility "
            f"{c['volatility']:.4g} and flat continuously-compounded rates.",
            "American pricing uses a CRR binomial tree with the reported step count.",
            "Greeks are reported in QuantLib's native units (vega per 1.0 vol, "
            "theta per year).",
            "No transaction costs, borrow costs or discrete dividends are modelled.",
        ],
    }


def implied_volatility(args: dict[str, Any]) -> dict[str, Any]:
    ql = _ql()
    c = _common(args, volatility_required=False)
    target = number(args.get("marketPrice"), "marketPrice", minimum=0.0)
    today = ql.Date.todaysDate()
    ql.Settings.instance().evaluationDate = today
    maturity = _date(ql, today, c["maturity"])
    process = _process(ql, today, c)
    option = ql.VanillaOption(_payoff(ql, c["optionType"], c["strike"]),
                              ql.EuropeanExercise(maturity))
    try:
        implied = float(option.impliedVolatility(target, process, 1e-8, 10000, 1e-8, 4.0))
    except Exception as exc:  # noqa: BLE001
        raise computation(f"QuantLib could not solve implied volatility: {exc}") from None
    return {
        "library": f"QuantLib {getattr(ql, '__version__', 'unknown')}",
        "operation": "implied_volatility",
        "result": {
            "impliedVolatility": implied,
            "marketPrice": target,
            "inputs": {
                "spot": c["spot"], "strike": c["strike"],
                "riskFreeRate": c["rate"], "dividendYield": c["dividend"],
                "maturityYears": c["maturity"], "optionType": c["optionType"],
                "dayCount": c["dayCount"],
            },
        },
        "assumptions": [
            "Implied volatility is the Black-Scholes-Merton volatility that reproduces "
            "the market price; it is model-dependent, not a forecast.",
            "The option is treated as European; an American early-exercise premium is ignored.",
        ],
    }


def yield_curve(args: dict[str, Any]) -> dict[str, Any]:
    ql = _ql()
    today = ql.Date.todaysDate()
    ql.Settings.instance().evaluationDate = today
    tenors = series(args.get("tenors"), "tenors", minimum=2)
    rates = series(args.get("rates"), "rates", minimum=2)
    if tenors.size != rates.size:
        raise invalid("`tenors` and `rates` must have the same length",
                      tenors=int(tenors.size), rates=int(rates.size))
    if np.any(tenors <= 0) or np.any(np.diff(tenors) <= 0):
        raise invalid("`tenors` must be positive and strictly increasing")
    day_count = _day_count(ql, choice(args.get("dayCount"), "dayCount", tuple(_DAY_COUNTS),
                                      default="actual365fixed"))
    dates = [today] + [_date(ql, today, float(t)) for t in tenors]
    curve_rates = [float(rates[0])] + [float(r) for r in rates]
    curve = ql.ZeroCurve(dates, curve_rates, day_count)
    curve.enableExtrapolation()
    points: list[dict[str, Any]] = []
    for tenor in tenors:
        date = _date(ql, today, float(tenor))
        points.append({
            "tenorYears": float(tenor),
            "discountFactor": float(curve.discount(date)),
            "zeroRate": float(curve.zeroRate(date, day_count, ql.Continuous).rate()),
            "forwardRate": float(curve.forwardRate(today, date, day_count, ql.Continuous).rate()),
        })
    return {
        "library": f"QuantLib {getattr(ql, '__version__', 'unknown')}",
        "operation": "yield_curve",
        "result": {"dayCount": choice(args.get("dayCount"), "dayCount",
                                      tuple(_DAY_COUNTS), default="actual365fixed"),
                   "points": points},
        "assumptions": [
            "Zero rates are continuously compounded on the declared day count.",
            "Interpolation is QuantLib's ZeroCurve default between the supplied nodes.",
            "Extrapolation beyond the last node is enabled; it is not observed market data.",
        ],
    }


def run(args: dict[str, Any]) -> dict[str, Any]:
    operation = choice(args.get("operation"), "operation",
                       ("price", "implied_volatility", "yield_curve"), default="price")
    if operation == "price":
        return price(args)
    if operation == "implied_volatility":
        return implied_volatility(args)
    return yield_curve(args)


__all__ = ["implied_volatility", "price", "run", "yield_curve"]
