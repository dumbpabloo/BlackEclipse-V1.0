"""Deterministic symbolic/numeric math and interactive equation plotting tools.

Provides two read-only, deterministic tools backed by SymPy + NumPy:
  * `math_compute` — exact & numerical algebra, calculus, limits, series,
    equation/system solving, and linear algebra, returning verified values and
    KaTeX-ready LaTeX.
  * `math_plot` — interactive 2D/3D Plotly equation & function visualization
    with automatic root/extrema annotations, tangent lines, and shaded definite
    integrals, emitted via `analysis.completed` so `ComputedFigures` renders
    the interactive Plotly chart inline in chat.
"""

from __future__ import annotations

import asyncio
import json
import math
import time
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from .json_safe import json_safe
from .tools import ToolContext, ToolDefinition, ToolRegistry

_MAX_EXPR_CHARS = 1000
_MATH_TIMEOUT_S = 10.0

_FORBIDDEN_TOKENS = (
    "__", "import", "exec", "eval", "open", "lambda", "getattr", "setattr",
    "delattr", "globals", "locals", "compile", "breakpoint", "input",
)


class MathComputeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation: Literal[
        "evaluate", "solve", "simplify", "factor", "expand",
        "diff", "integrate", "limit", "series", "matrix",
    ] = "evaluate"
    expression: str = Field(..., min_length=1, max_length=_MAX_EXPR_CHARS)
    variable: Optional[str] = Field(default=None, max_length=32)
    variables: Optional[list[str]] = Field(default=None)
    order: int = Field(default=1, ge=1, le=12)
    lower: Optional[str | float | int] = None
    upper: Optional[str | float | int] = None
    point: Optional[str | float | int] = None
    direction: Literal["+", "-", "+-"] = "+-"
    matrix_op: Optional[Literal[
        "det", "inv", "rref", "eigenvals", "eigenvects", "transpose", "rank", "trace",
    ]] = None
    precision: int = Field(default=12, ge=2, le=50)


class MathPlotInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expressions: list[str] = Field(..., min_length=1, max_length=6)
    kind: Literal["2d", "3d"] = "2d"
    variable: str = Field(default="x", max_length=16)
    y_variable: str = Field(default="y", max_length=16)
    x_range: tuple[float, float] = (-10.0, 10.0)
    y_range: Optional[tuple[float, float]] = None
    title: Optional[str] = Field(default=None, max_length=160)
    annotate: bool = True
    tangent_at: Optional[float] = None
    shade_integral: Optional[tuple[float, float]] = None
    samples: int = Field(default=400, ge=40, le=2000)


def _check_safe_expr(text: str) -> str:
    cleaned = (text or "").strip()
    if not cleaned:
        raise ValueError("expression is empty")
    if len(cleaned) > _MAX_EXPR_CHARS:
        raise ValueError(f"expression exceeds {_MAX_EXPR_CHARS} characters")
    lowered = cleaned.lower()
    for bad in _FORBIDDEN_TOKENS:
        if bad in lowered:
            raise ValueError(f"forbidden token in expression: {bad}")
    return cleaned


def _sympy_env():
    import sympy as sp
    from sympy.parsing.sympy_parser import (
        convert_xor,
        implicit_multiplication_application,
        parse_expr,
        standard_transformations,
    )

    transformations = standard_transformations + (
        implicit_multiplication_application,
        convert_xor,
    )
    def _list_mean(values: list[Any]) -> Any:
        vals = [sp.sympify(v) for v in values]
        if not vals:
            raise ValueError("statistics list is empty")
        return sp.Add(*vals) / len(vals)

    def _list_variance(values: list[Any], ddof: int = 1) -> Any:
        vals = [sp.sympify(v) for v in values]
        if len(vals) <= ddof:
            raise ValueError("not enough values for variance")
        mu = sp.Add(*vals) / len(vals)
        return sp.Add(*[(v - mu) ** 2 for v in vals]) / (len(vals) - ddof)

    def _list_median(values: list[Any]) -> Any:
        vals = sorted(sp.sympify(v) for v in values)
        if not vals:
            raise ValueError("statistics list is empty")
        mid = len(vals) // 2
        if len(vals) % 2:
            return vals[mid]
        return (vals[mid - 1] + vals[mid]) / 2

    def _list_mode(values: list[Any]) -> Any:
        vals = [sp.sympify(v) for v in values]
        if not vals:
            raise ValueError("statistics list is empty")
        counts: dict[Any, int] = {}
        for v in vals:
            counts[v] = counts.get(v, 0) + 1
        best = max(counts.values())
        return next(v for v, c in counts.items() if c == best)

    safe_locals: dict[str, Any] = {
        "pi": sp.pi,
        "e": sp.E,
        "E": sp.E,
        "I": sp.I,
        "oo": sp.oo,
        "inf": sp.oo,
        "sin": sp.sin,
        "cos": sp.cos,
        "tan": sp.tan,
        "csc": sp.csc,
        "sec": sp.sec,
        "cot": sp.cot,
        "asin": sp.asin,
        "acos": sp.acos,
        "atan": sp.atan,
        "arcsin": sp.asin,
        "arccos": sp.acos,
        "arctan": sp.atan,
        "sinh": sp.sinh,
        "cosh": sp.cosh,
        "tanh": sp.tanh,
        "exp": sp.exp,
        "log": sp.log,
        "ln": sp.log,
        "log10": lambda v: sp.log(v, 10),
        "log2": lambda v: sp.log(v, 2),
        "sqrt": sp.sqrt,
        "cbrt": sp.cbrt,
        "abs": sp.Abs,
        "Abs": sp.Abs,
        "floor": sp.floor,
        "ceiling": sp.ceiling,
        "ceil": sp.ceiling,
        "factorial": sp.factorial,
        "gamma": sp.gamma,
        "sign": sp.sign,
        "Mod": sp.Mod,
        "binomial": sp.binomial,
        "Eq": sp.Eq,
        # Composition helpers so `evaluate` can handle a full expression such
        # as integrate(exp(-x^2),(x,-oo,oo)) or diff(x^3, x) in one call.
        "integrate": sp.integrate,
        "diff": sp.diff,
        "limit": sp.limit,
        "series": sp.series,
        "solve": sp.solve,
        "simplify": sp.simplify,
        "factor": sp.factor,
        "expand": sp.expand,
        # Summary statistics over plain lists, e.g. mean([1, 2, 3]).
        "mean": _list_mean,
        "median": _list_median,
        "mode": _list_mode,
        "stdev": lambda vals: sp.sqrt(_list_variance(vals, 1)),
        "variance": lambda vals: _list_variance(vals, 1),
        "pstdev": lambda vals: sp.sqrt(_list_variance(vals, 0)),
        "pvariance": lambda vals: _list_variance(vals, 0),
        "sum": sum,
        "min": min,
        "max": max,
        "len": len,
    }
    # Build a strict global_dict with empty builtins so SymPy's parse_expr
    # cannot reach Python builtins (`__import__`, `open`, `eval`, etc.).
    safe_globals: dict[str, Any] = {
        "__builtins__": {},
        "Symbol": sp.Symbol,
        "Integer": sp.Integer,
        "Float": sp.Float,
        "Rational": sp.Rational,
        "Function": sp.Function,
    }
    return sp, parse_expr, transformations, safe_locals, safe_globals


def _parse_single(expr_text: str, *, allow_equation: bool = True):
    sp, parse_expr, transformations, safe_locals, safe_globals = _sympy_env()
    cleaned = _check_safe_expr(expr_text)
    # Strip optional leading "y = " or "f(x) = " when not solving an equation.
    if not allow_equation and "=" in cleaned:
        lhs, rhs = cleaned.split("=", 1)
        lhs_s = lhs.strip()
        if lhs_s in ("y", "z") or (
            lhs_s.endswith(")") and "(" in lhs_s and lhs_s.split("(", 1)[0].strip().isalpha()
        ):
            cleaned = rhs.strip()
    if allow_equation and "=" in cleaned and "==" not in cleaned and "<=" not in cleaned and ">=" not in cleaned:
        lhs_raw, rhs_raw = cleaned.split("=", 1)
        lhs = parse_expr(
            lhs_raw.strip(),
            local_dict=safe_locals,
            global_dict=safe_globals,
            transformations=transformations,
        )
        rhs = parse_expr(
            rhs_raw.strip(),
            local_dict=safe_locals,
            global_dict=safe_globals,
            transformations=transformations,
        )
        return sp.Eq(lhs, rhs)
    return parse_expr(
        cleaned,
        local_dict=safe_locals,
        global_dict=safe_globals,
        transformations=transformations,
    )


def _numeric_approx(expr: Any, precision: int) -> Optional[Any]:
    import sympy as sp

    try:
        val = sp.N(expr, precision)
        if getattr(val, "is_real", False) and val.is_number:
            f = float(val)
            return f if math.isfinite(f) else str(val)
        if val.is_number:
            return str(val)
    except Exception:  # noqa: BLE001
        return None
    return None


def _pick_symbol(expr: Any, variable: Optional[str]):
    import sympy as sp

    if variable:
        return sp.Symbol(variable.strip())
    free = sorted(getattr(expr, "free_symbols", set()), key=lambda s: s.name)
    if not free:
        return sp.Symbol("x")
    for preferred in ("x", "t", "y", "z", "n"):
        for sym in free:
            if sym.name == preferred:
                return sym
    return free[0]


def _run_math_compute_sync(model: MathComputeInput) -> dict[str, Any]:
    import sympy as sp

    op = model.operation
    prec = model.precision

    if op == "matrix":
        raw = json.loads(model.expression)
        if not isinstance(raw, list) or not raw or not all(isinstance(r, list) for r in raw):
            raise ValueError("matrix expression must be a JSON 2D array, e.g. [[1, 2], [3, 4]]")
        mat = sp.Matrix([[_parse_single(str(cell), allow_equation=False) for cell in row] for row in raw])
        mop = model.matrix_op or "det"
        if mop == "det":
            res = mat.det()
        elif mop == "inv":
            res = mat.inv()
        elif mop == "rref":
            res, pivots = mat.rref()
            return {
                "operation": "matrix",
                "matrixOp": mop,
                "inputLatex": sp.latex(mat),
                "exact": str(res),
                "pivots": list(pivots),
                "latex": sp.latex(res),
            }
        elif mop == "eigenvals":
            res = mat.eigenvals()
            return {
                "operation": "matrix",
                "matrixOp": mop,
                "inputLatex": sp.latex(mat),
                "exact": {str(k): int(v) for k, v in res.items()},
                "latex": ", ".join(f"{sp.latex(k)} \\text{{ (mult. {v})}}" for k, v in res.items()),
            }
        elif mop == "eigenvects":
            ev = mat.eigenvects()
            out = [
                {
                    "eigenvalue": str(val),
                    "multiplicity": int(mult),
                    "vectors": [str(v.T) for v in vecs],
                }
                for val, mult, vecs in ev
            ]
            return {
                "operation": "matrix",
                "matrixOp": mop,
                "inputLatex": sp.latex(mat),
                "exact": out,
                "latex": sp.latex(mat),
            }
        elif mop == "transpose":
            res = mat.T
        elif mop == "rank":
            res = sp.Integer(mat.rank())
        elif mop == "trace":
            res = mat.trace()
        else:
            raise ValueError(f"unsupported matrix_op: {mop}")
        return {
            "operation": "matrix",
            "matrixOp": mop,
            "inputLatex": sp.latex(mat),
            "exact": str(res),
            "numeric": _numeric_approx(res, prec) if not isinstance(res, sp.MatrixBase) else None,
            "latex": sp.latex(res),
        }

    if op == "solve":
        raw_system = model.expression.strip()
        if (raw_system.startswith("[") and raw_system.endswith("]")) or (
            raw_system.startswith("{") and raw_system.endswith("}")
        ):
            raw_system = raw_system[1:-1].strip()
        parts = [p.strip() for p in raw_system.split(";") if p.strip()]
        if len(parts) == 1 and "," in parts[0] and "=" in parts[0]:
            parts = [p.strip() for p in parts[0].split(",") if p.strip()]
        eqs = [_parse_single(p, allow_equation=True) for p in parts]
        if model.variables:
            syms = [sp.Symbol(v.strip()) for v in model.variables if v.strip()]
        elif model.variable:
            syms = [sp.Symbol(model.variable.strip())]
        else:
            all_syms: set[Any] = set()
            for eq in eqs:
                all_syms |= getattr(eq, "free_symbols", set())
            syms = sorted(all_syms, key=lambda s: s.name) or [sp.Symbol("x")]
        sol = sp.solve(eqs if len(eqs) > 1 else eqs[0], syms if len(syms) > 1 else syms[0], dict=True)
        solutions_exact: list[dict[str, str]] = []
        solutions_numeric: list[dict[str, Any]] = []
        latex_parts: list[str] = []
        for entry in sol:
            if isinstance(entry, dict):
                solutions_exact.append({str(k): str(v) for k, v in entry.items()})
                solutions_numeric.append({str(k): _numeric_approx(v, prec) for k, v in entry.items()})
                latex_parts.append(
                    ", ".join(f"{sp.latex(k)} = {sp.latex(v)}" for k, v in entry.items())
                )
        return {
            "operation": "solve",
            "inputLatex": ", \\; ".join(sp.latex(e) for e in eqs),
            "solutions": solutions_exact,
            "numeric": solutions_numeric,
            "exact": str(solutions_exact),
            "latex": " \\quad \\text{or} \\quad ".join(latex_parts) if latex_parts else "\\emptyset",
        }

    expr = _parse_single(model.expression, allow_equation=False)
    sym = _pick_symbol(expr, model.variable)

    if op == "evaluate":
        simplified = sp.simplify(expr)
        return {
            "operation": "evaluate",
            "inputLatex": sp.latex(expr),
            "exact": str(simplified),
            "numeric": _numeric_approx(simplified, prec),
            "latex": sp.latex(simplified),
        }
    if op == "simplify":
        res = sp.simplify(expr)
    elif op == "factor":
        res = sp.factor(expr)
    elif op == "expand":
        res = sp.expand(expr)
    elif op == "diff":
        res = sp.diff(expr, sym, model.order)
    elif op == "integrate":
        if model.lower is not None and model.upper is not None:
            lo = _parse_single(str(model.lower), allow_equation=False)
            hi = _parse_single(str(model.upper), allow_equation=False)
            res = sp.integrate(expr, (sym, lo, hi))
        else:
            res = sp.integrate(expr, sym)
    elif op == "limit":
        pt = _parse_single(str(model.point if model.point is not None else "0"), allow_equation=False)
        res = sp.limit(expr, sym, pt, dir=model.direction)
    elif op == "series":
        pt = _parse_single(str(model.point if model.point is not None else "0"), allow_equation=False)
        order = model.order if model.order > 1 else 6
        res = sp.series(expr, sym, pt, n=order)
    else:
        raise ValueError(f"unsupported operation: {op}")

    return {
        "operation": op,
        "variable": sym.name,
        "inputLatex": sp.latex(expr),
        "exact": str(res),
        "numeric": _numeric_approx(res, prec),
        "latex": sp.latex(res),
    }


def _run_math_plot_sync(model: MathPlotInput) -> tuple[dict[str, Any], dict[str, Any]]:
    import numpy as np
    import sympy as sp

    xmin, xmax = float(model.x_range[0]), float(model.x_range[1])
    if not (math.isfinite(xmin) and math.isfinite(xmax) and xmax > xmin):
        raise ValueError("x_range must be [min, max] with max > min")

    parsed_exprs = [_parse_single(raw, allow_equation=False) for raw in model.expressions]
    colors = ["#38bdf8", "#a78bfa", "#34d399", "#fbbf24", "#f472b6", "#fb7185"]

    if model.kind == "3d":
        x_sym = sp.Symbol(model.variable)
        y_sym = sp.Symbol(model.y_variable)
        ymin, ymax = (float(model.y_range[0]), float(model.y_range[1])) if model.y_range else (-5.0, 5.0)
        if not (math.isfinite(ymin) and math.isfinite(ymax) and ymax > ymin):
            raise ValueError("y_range must be [min, max] with max > min")
        n = min(max(int(math.sqrt(model.samples) * 2.5), 25), 80)
        xs = np.linspace(xmin, xmax, n)
        ys = np.linspace(ymin, ymax, n)
        X, Y = np.meshgrid(xs, ys)
        expr = parsed_exprs[0]
        fn = sp.lambdify((x_sym, y_sym), expr, modules=["numpy"])
        with np.errstate(all="ignore"):
            Z = np.asarray(fn(X, Y), dtype=float)
            if Z.ndim == 0:
                Z = np.full_like(X, float(Z))
            Z = np.where(np.isfinite(Z), Z, np.nan)
        z_list = [[None if not math.isfinite(v) else round(float(v), 6) for v in row] for row in Z]
        fig = {
            "data": [{
                "type": "surface",
                "x": [round(float(v), 6) for v in xs],
                "y": [round(float(v), 6) for v in ys],
                "z": z_list,
                "colorscale": "Viridis",
                "name": model.expressions[0],
            }],
            "layout": {
                "title": {"text": model.title or f"z = {model.expressions[0]}"},
                "scene": {
                    "xaxis": {"title": model.variable},
                    "yaxis": {"title": model.y_variable},
                    "zaxis": {"title": "z"},
                },
                "margin": {"l": 20, "r": 20, "t": 44, "b": 20},
            },
        }
        summary = {
            "kind": "3d",
            "expressions": model.expressions,
            "latex": [sp.latex(e) for e in parsed_exprs],
            "xRange": [xmin, xmax],
            "yRange": [ymin, ymax],
        }
        return fig, summary

    x_sym = sp.Symbol(model.variable)
    xs = np.linspace(xmin, xmax, model.samples)
    traces: list[dict[str, Any]] = []
    annotations_summary: dict[str, Any] = {}

    for idx, (raw, expr) in enumerate(zip(model.expressions, parsed_exprs)):
        fn = sp.lambdify(x_sym, expr, modules=["numpy"])
        with np.errstate(all="ignore"):
            ys = np.asarray(fn(xs), dtype=float)
            if ys.ndim == 0:
                ys = np.full_like(xs, float(ys))
            # Clip extreme asymptote spikes so the curve stays legible.
            finite = ys[np.isfinite(ys)]
            if finite.size > 0:
                med = float(np.median(np.abs(finite)))
                cap = max(med * 50.0, 1e4)
                ys = np.where(np.abs(ys) > cap, np.nan, ys)
        traces.append({
            "type": "scatter",
            "mode": "lines",
            "name": raw,
            "x": [round(float(v), 6) for v in xs],
            "y": [None if not math.isfinite(v) else round(float(v), 6) for v in ys],
            "line": {"color": colors[idx % len(colors)], "width": 2.4},
        })

    # Optional shaded definite integral on the primary curve.
    if model.shade_integral is not None:
        a, b = float(model.shade_integral[0]), float(model.shade_integral[1])
        lo, hi = min(a, b), max(a, b)
        fn0 = sp.lambdify(x_sym, parsed_exprs[0], modules=["numpy"])
        sx = np.linspace(lo, hi, max(80, model.samples // 2))
        with np.errstate(all="ignore"):
            sy = np.asarray(fn0(sx), dtype=float)
            if sy.ndim == 0:
                sy = np.full_like(sx, float(sy))
        valid = np.isfinite(sy)
        area_val = float(np.trapezoid(sy[valid], sx[valid])) if np.sum(valid) >= 2 else None
        if a > b and area_val is not None:
            area_val = -area_val
        annotations_summary["integral"] = {
            "bounds": [a, b],
            "numeric": round(area_val, 6) if area_val is not None and math.isfinite(area_val) else None,
        }
        traces.append({
            "type": "scatter",
            "mode": "lines",
            "fill": "tozeroy",
            "fillcolor": "rgba(56, 189, 248, 0.22)",
            "line": {"color": "rgba(56, 189, 248, 0.5)", "width": 1},
            "name": f"Area [{a:g}, {b:g}] ≈ {area_val:.4g}" if area_val is not None else f"Area [{a:g}, {b:g}]",
            "x": [round(float(v), 6) for v in sx],
            "y": [None if not math.isfinite(v) else round(float(v), 6) for v in sy],
        })

    # Optional tangent line at x = tangent_at for the primary curve.
    if model.tangent_at is not None:
        x0 = float(model.tangent_at)
        expr0 = parsed_exprs[0]
        deriv0 = sp.diff(expr0, x_sym)
        y0_val = _numeric_approx(expr0.subs(x_sym, x0), 10)
        slope_val = _numeric_approx(deriv0.subs(x_sym, x0), 10)
        if isinstance(y0_val, (int, float)) and isinstance(slope_val, (int, float)):
            span = (xmax - xmin) * 0.25
            tx = np.linspace(max(xmin, x0 - span), min(xmax, x0 + span), 40)
            ty = y0_val + slope_val * (tx - x0)
            annotations_summary["tangent"] = {
                "x0": x0, "y0": round(y0_val, 6), "slope": round(slope_val, 6),
            }
            traces.append({
                "type": "scatter",
                "mode": "lines",
                "name": f"Tangent at x={x0:g} (m={slope_val:.4g})",
                "x": [round(float(v), 6) for v in tx],
                "y": [round(float(v), 6) for v in ty],
                "line": {"color": "#fbbf24", "width": 2, "dash": "dash"},
            })

    # Automatic real roots and critical points for the primary curve.
    if model.annotate:
        expr0 = parsed_exprs[0]
        roots_pts: list[tuple[float, float]] = []
        extrema_pts: list[tuple[float, float]] = []
        try:
            for r in sp.solve(expr0, x_sym):
                rv = _numeric_approx(r, 8)
                if isinstance(rv, (int, float)) and xmin <= rv <= xmax:
                    roots_pts.append((round(rv, 6), 0.0))
        except Exception:  # noqa: BLE001
            pass
        # Supplement with numerical sign-change roots on the sampled curve
        # (catches periodic functions like sin(x) and transcendental equations
        # like x - cos(x) = 0 that symbolic solve misses).
        if traces and traces[0].get("y"):
            ys0 = traces[0]["y"]
            for i in range(len(xs) - 1):
                y1, y2 = ys0[i], ys0[i + 1]
                if y1 is None or y2 is None:
                    continue
                if y1 == 0.0:
                    cand = round(float(xs[i]), 6)
                elif (y1 < 0.0 < y2) or (y2 < 0.0 < y1):
                    # Skip vertical asymptote sign jumps (huge discontinuity).
                    if abs(y2 - y1) > 100.0:
                        continue
                    frac = abs(y1) / (abs(y1) + abs(y2))
                    cand = round(float(xs[i] + frac * (xs[i + 1] - xs[i])), 6)
                else:
                    continue
                if not any(abs(cand - r[0]) < (xmax - xmin) * 1e-2 for r in roots_pts):
                    roots_pts.append((cand, 0.0))
            roots_pts.sort(key=lambda p: p[0])
            roots_pts = roots_pts[:20]
        try:
            deriv0 = sp.diff(expr0, x_sym)
            for c in sp.solve(deriv0, x_sym):
                cv = _numeric_approx(c, 8)
                if isinstance(cv, (int, float)) and xmin <= cv <= xmax:
                    yv = _numeric_approx(expr0.subs(x_sym, cv), 8)
                    if isinstance(yv, (int, float)):
                        extrema_pts.append((round(cv, 6), round(yv, 6)))
        except Exception:  # noqa: BLE001
            pass

        if roots_pts:
            annotations_summary["roots"] = [p[0] for p in roots_pts]
            traces.append({
                "type": "scatter",
                "mode": "markers",
                "name": "Roots",
                "x": [p[0] for p in roots_pts],
                "y": [p[1] for p in roots_pts],
                "marker": {"color": "#34d399", "size": 9, "symbol": "circle"},
            })
        if extrema_pts:
            annotations_summary["extrema"] = [{"x": p[0], "y": p[1]} for p in extrema_pts]
            traces.append({
                "type": "scatter",
                "mode": "markers",
                "name": "Critical points",
                "x": [p[0] for p in extrema_pts],
                "y": [p[1] for p in extrema_pts],
                "marker": {"color": "#f472b6", "size": 9, "symbol": "diamond"},
            })

    layout: dict[str, Any] = {
        "title": {"text": model.title or ", ".join(model.expressions)},
        "xaxis": {"title": model.variable, "zeroline": True, "zerolinewidth": 1.5},
        "yaxis": {"title": f"f({model.variable})", "zeroline": True, "zerolinewidth": 1.5},
        "hovermode": "x unified",
        "legend": {"orientation": "h", "y": -0.18},
        "margin": {"l": 48, "r": 20, "t": 44, "b": 48},
    }
    if model.y_range is not None:
        layout["yaxis"]["range"] = [float(model.y_range[0]), float(model.y_range[1])]

    fig = {"data": traces, "layout": layout}
    summary = {
        "kind": "2d",
        "expressions": model.expressions,
        "latex": [sp.latex(e) for e in parsed_exprs],
        "xRange": [xmin, xmax],
        **annotations_summary,
    }
    return fig, summary


async def math_compute(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Deterministic symbolic & numerical mathematics via SymPy."""
    try:
        model = MathComputeInput(**{k: v for k, v in args.items() if v is not None})
    except Exception as exc:  # noqa: BLE001
        return f"Invalid math_compute input: {exc}", {"status": "ERROR", "error": str(exc)}

    try:
        out = await asyncio.wait_for(
            asyncio.to_thread(_run_math_compute_sync, model),
            timeout=_MATH_TIMEOUT_S,
        )
    except ImportError:
        return (
            "UNAVAILABLE: SymPy is not installed in this Python runtime.",
            {"status": "UNAVAILABLE", "code": "MATH_LIBRARY_MISSING"},
        )
    except asyncio.TimeoutError:
        return (
            "Timed out computing the symbolic expression (limit 10s). Try a simpler or numerical form.",
            {"status": "ERROR", "code": "TIMED_OUT"},
        )
    except Exception as exc:  # noqa: BLE001
        return (
            f"Could not compute `{model.expression}` ({model.operation}): {exc}",
            {"status": "ERROR", "error": str(exc)},
        )

    payload = json_safe({"status": "OK", **out})
    parts = [f"Worked out by Eclipse ({model.operation})."]
    if out.get("exact") is not None:
        parts.append(f"Exact: {out['exact']}")
    if out.get("numeric") is not None:
        parts.append(f"Numeric: {out['numeric']}")
    if out.get("latex"):
        parts.append(f"LaTeX: $${out['latex']}$$")
    return "\n".join(parts), payload


async def math_plot(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Plot 2D/3D mathematical equations interactively via Plotly inline in chat."""
    try:
        model = MathPlotInput(**{k: v for k, v in args.items() if v is not None})
    except Exception as exc:  # noqa: BLE001
        return f"Invalid math_plot input: {exc}", {"status": "ERROR", "error": str(exc)}

    started = time.monotonic()
    try:
        fig, summary = await asyncio.wait_for(
            asyncio.to_thread(_run_math_plot_sync, model),
            timeout=_MATH_TIMEOUT_S,
        )
    except ImportError:
        return (
            "UNAVAILABLE: SymPy/NumPy are not installed in this Python runtime.",
            {"status": "UNAVAILABLE", "code": "MATH_LIBRARY_MISSING"},
        )
    except asyncio.TimeoutError:
        return (
            "Timed out plotting the expression (limit 10s). Try a narrower domain or simpler formula.",
            {"status": "ERROR", "code": "TIMED_OUT"},
        )
    except Exception as exc:  # noqa: BLE001
        return (
            f"Could not plot {model.expressions}: {exc}",
            {"status": "ERROR", "error": str(exc)},
        )

    duration_ms = int((time.monotonic() - started) * 1000)
    result_blob = json_safe({
        "status": "ok",
        "outputs": {
            "__plotly_figures__": [fig],
            **summary,
        },
        "figures": [{
            "kind": "plotly",
            "label": "computed",
            "artifact": None,
            "series": list(model.expressions),
            "seed": None,
            "isEvidence": False,
            "format": "plotly",
            "origin": "plotly",
        }],
        "artifacts": [],
        "provenance": {
            "kind": "computed",
            "label": "Worked out by Eclipse",
            "detail": f"Interactive {model.kind.upper()} plot of {', '.join(model.expressions)}",
        },
    })

    # Emit `analysis.completed` so the chat UI's existing `ComputedFigures`
    # renderer displays the interactive Plotly figure inline automatically.
    try:
        from .code.tools import emit_code_event  # noqa: PLC0415

        await emit_code_event(ctx, "analysis.completed", {
            "status": "ok",
            "code": None,
            "artifacts": 0,
            "durationMs": duration_ms,
            "result": result_blob,
        })
    except Exception:  # noqa: BLE001 - best-effort UI event
        pass

    lines = [
        f"Plotted interactive {model.kind.upper()} graph for: {', '.join(model.expressions)} "
        f"(domain x in [{model.x_range[0]:g}, {model.x_range[1]:g}]).",
    ]
    if summary.get("roots"):
        lines.append(f"Real roots in view: {summary['roots']}")
    if summary.get("extrema"):
        lines.append(f"Critical points in view: {summary['extrema']}")
    if summary.get("tangent"):
        t = summary["tangent"]
        lines.append(f"Tangent at x={t['x0']}: y0={t['y0']}, slope={t['slope']}")
    if summary.get("integral"):
        ig = summary["integral"]
        lines.append(f"Shaded integral on {ig['bounds']}: {ig['numeric']}")
    return "\n".join(lines), json_safe({"status": "OK", **summary})


def register_math_tools(registry: ToolRegistry) -> None:
    """Register `math_compute` and `math_plot` on the shared tool registry."""
    registry.register(ToolDefinition(
        name="math_compute",
        description=(
            "Deterministic symbolic and numerical math (SymPy): evaluate exact/decimal "
            "expressions (including compositions like integrate(exp(-x^2),(x,-oo,oo)) "
            "and list statistics mean/median/stdev/variance), solve equations or systems "
            "(use ';' or ',' between system equations), simplify, factor, expand, "
            "differentiate, integrate (definite or indefinite), compute limits, "
            "Taylor series, and matrix operations (det, inv, rref, eigenvals, eigenvects, "
            "rank, trace). Returns exact value, numeric approximation, and KaTeX-ready LaTeX."
        ),
        input_schema=MathComputeInput.model_json_schema(),
        handler=math_compute,
        permission="read",
        risk="low",
    ))
    registry.register(ToolDefinition(
        name="math_plot",
        description=(
            "Render an interactive 2D or 3D Plotly graph of one or more mathematical "
            "equations/functions inline in chat. Automatically highlights real roots and "
            "critical points (extrema), and optionally draws a tangent line (`tangent_at`) "
            "or shaded definite integral (`shade_integral`)."
        ),
        input_schema=MathPlotInput.model_json_schema(),
        handler=math_plot,
        permission="read",
        risk="low",
    ))


MATH_TOOL_NAMES = ("math_compute", "math_plot")

__all__ = [
    "MATH_TOOL_NAMES",
    "MathComputeInput",
    "MathPlotInput",
    "math_compute",
    "math_plot",
    "register_math_tools",
]
