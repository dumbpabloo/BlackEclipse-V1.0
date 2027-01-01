"""Tests for deterministic symbolic/numeric math (`math_compute`), interactive
equation plotting (`math_plot`), and math intent routing (`request_intent`).
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from harness.code.request_intent import classify_code_request
from harness.math_tools import math_compute, math_plot, register_math_tools
from harness.tools import ToolContext, ToolRegistry


def _ctx() -> ToolContext:
    return ToolContext(run_id="test-math-run", log=None, session_id="test-math-session")


def test_math_tools_register_cleanly():
    reg = ToolRegistry()
    register_math_tools(reg)
    names = set(reg.names())
    assert "math_compute" in names
    assert "math_plot" in names


@pytest.mark.asyncio
async def test_math_compute_evaluate_and_algebra():
    text, data = await math_compute({"operation": "evaluate", "expression": "2^10 + sqrt(144)"}, _ctx())
    assert data["status"] == "OK"
    assert data["exact"] == "1036"
    assert data["numeric"] == 1036.0
    assert "1036" in text

    _, solved = await math_compute({"operation": "solve", "expression": "x^2 - 5x + 6 = 0"}, _ctx())
    assert solved["status"] == "OK"
    roots = [s["x"] for s in solved["solutions"]]
    assert set(roots) == {"2", "3"}
    assert "x = 2" in solved["latex"] and "x = 3" in solved["latex"]

    _, sys_sol = await math_compute(
        {"operation": "solve", "expression": "x + y = 10; 2x - y = 5", "variables": ["x", "y"]},
        _ctx(),
    )
    assert sys_sol["status"] == "OK"
    assert sys_sol["solutions"] == [{"x": "5", "y": "5"}]

    # Bracket/comma list notation is accepted too.
    _, bracket_sol = await math_compute(
        {"operation": "solve", "expression": "[x + y = 3, x - y = 1]"},
        _ctx(),
    )
    assert bracket_sol["status"] == "OK"
    assert bracket_sol["solutions"] == [{"x": "2", "y": "1"}]

    # evaluate accepts composed calculus and list statistics.
    _, gauss = await math_compute(
        {"operation": "evaluate", "expression": "integrate(exp(-x^2),(x,-oo,oo))"},
        _ctx(),
    )
    assert gauss["status"] == "OK"
    assert "sqrt(pi)" in gauss["exact"]

    _, stats = await math_compute(
        {"operation": "evaluate", "expression": "mean([1, 2, 3, 4, 5])"},
        _ctx(),
    )
    assert stats["status"] == "OK"
    assert stats["exact"] == "3"
    assert stats["numeric"] == 3.0


@pytest.mark.asyncio
async def test_math_compute_calculus_and_matrix():
    _, diff = await math_compute({"operation": "diff", "expression": "f(x) = x^3 + 2x^2 - 5x + 1"}, _ctx())
    assert diff["status"] == "OK"
    assert diff["exact"] == "3*x**2 + 4*x - 5"

    _, integ = await math_compute(
        {"operation": "integrate", "expression": "x^2", "lower": 0, "upper": 3},
        _ctx(),
    )
    assert integ["status"] == "OK"
    assert integ["exact"] == "9"
    assert integ["numeric"] == 9.0

    _, lim = await math_compute({"operation": "limit", "expression": "sin(x)/x", "point": 0}, _ctx())
    assert lim["status"] == "OK"
    assert lim["exact"] == "1"

    _, mat = await math_compute(
        {"operation": "matrix", "expression": "[[1, 2], [3, 4]]", "matrix_op": "det"},
        _ctx(),
    )
    assert mat["status"] == "OK"
    assert mat["exact"] == "-2"


@pytest.mark.asyncio
async def test_math_compute_rejects_unsafe_tokens():
    _, data = await math_compute(
        {"operation": "evaluate", "expression": "__import__('os').system('echo hi')"},
        _ctx(),
    )
    assert data["status"] == "ERROR"


@pytest.mark.asyncio
async def test_math_plot_2d_with_annotations_and_integral():
    text, data = await math_plot(
        {
            "expressions": ["x^2 - 4x + 3"],
            "x_range": [-1, 5],
            "annotate": True,
            "tangent_at": 3.0,
            "shade_integral": [1.0, 3.0],
        },
        _ctx(),
    )
    assert data["status"] == "OK"
    assert data["kind"] == "2d"
    assert set(data["roots"]) == {1.0, 3.0}
    assert data["extrema"] == [{"x": 2.0, "y": -1.0}]
    assert data["tangent"]["slope"] == pytest.approx(2.0, abs=1e-4)
    assert data["integral"]["numeric"] == pytest.approx(-4.0 / 3.0, abs=1e-2)
    assert "Plotted interactive 2D graph" in text


@pytest.mark.asyncio
async def test_math_plot_3d_surface():
    _, data = await math_plot(
        {
            "expressions": ["sin(sqrt(x^2 + y^2))"],
            "kind": "3d",
            "x_range": [-4, 4],
            "y_range": [-4, 4],
        },
        _ctx(),
    )
    assert data["status"] == "OK"
    assert data["kind"] == "3d"


@pytest.mark.asyncio
async def test_math_plot_asymptote_and_transcendental_roots():
    # Asymptote (1/x) must not crash or invent a false root at x=0.
    _, asym = await math_plot({"expressions": ["1/x"], "x_range": [-5, 5]}, _ctx())
    assert asym["status"] == "OK"
    assert not asym.get("roots")

    # Transcendental equation (x - cos(x)) finds numerical root ~0.739.
    _, trans = await math_plot({"expressions": ["x - cos(x)"], "x_range": [-2, 2]}, _ctx())
    assert trans["status"] == "OK"
    assert any(abs(r - 0.739085) < 0.02 for r in trans.get("roots", []))


@pytest.mark.asyncio
async def test_math_compute_blocks_python_builtins():
    _, data = await math_compute({"operation": "evaluate", "expression": "chr(65)"}, _ctx())
    # With __builtins__={}, chr is treated as an undefined symbol/function, never executed as 'A'.
    assert data.get("exact") != "A"


def test_math_queries_do_not_route_to_code_question():
    for q in [
        "find the derivative of the function f(x) = x^3 + 2x",
        "what is the derivative of the function f(x) = x^2?",
        "solve for variable x in 3x + 5 = 20",
        "find the roots of the equation x^2 - 4x + 3 = 0",
        "integrate sin(x)^2 dx",
    ]:
        verdict = classify_code_request(q)
        assert verdict.verdict == "data_task", f"misrouted {q!r} -> {verdict.verdict}"

    # Explicit code anchors still route to code_question / code_change.
    assert classify_code_request("find the derivative function in the codebase").verdict == "code_question"
