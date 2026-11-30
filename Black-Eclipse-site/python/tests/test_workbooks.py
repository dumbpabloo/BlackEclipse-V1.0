"""W10: live workbook creation and independent verification."""

from __future__ import annotations

import io

import pytest

from harness.tools import ToolContext, ToolRegistry
from harness.workbooks.service import build_workbook, verify_workbook
from harness.workbooks.tools import register_workbook_tools


def _dcf_spec() -> dict:
    return {
        "title": "DCF fixture",
        "sheets": [
            {"name": "Inputs", "cells": {
                "A1": "Revenue", "B1": 100,
                "A2": "Growth", "B2": 0.10,
                "A3": "WACC", "B3": 0.08,
                "A4": "Terminal growth", "B4": 0.02,
            }},
            {"name": "Model", "cells": {
                "A1": "Next revenue", "B1": "=Inputs!B1*(1+Inputs!B2)",
                "A2": "Value", "B2": "=Model!B1/(Inputs!B3-Inputs!B4)",
            }},
        ],
        "inputs": ["Inputs!B1", "Inputs!B2", "Inputs!B3", "Inputs!B4"],
        "namedRanges": {"WACC": "Inputs!$B$3"},
        "requireFormulas": ["Model!B1", "Model!B2"],
        "sensitivity": [{
            "sheet": "Sensitivity",
            "topLeft": "B2",
            "grid": [
                ["=Model!B2", "=Model!B2", "=Model!B2"],
                ["=Model!B2", "=Model!B2", "=Model!B2"],
                ["=Model!B2", "=Model!B2", "=Model!B2"],
            ],
            "center": "Sensitivity!C3",
            "expected": "=Model!B2",
        }],
    }


def _checks(result):
    return {check["id"]: check["status"] for check in result["checks"]}


def test_dcf_fixture_recalculates_and_asserts_the_sensitivity_centre():
    data = build_workbook(_dcf_spec())
    result = verify_workbook(data, spec=_dcf_spec(), render=False)
    checks = _checks(result)
    assert checks["formulas.present"] == "pass"
    assert checks["formulas.content"] == "pass"
    assert checks["namedRanges.present"] == "pass"
    assert checks["formulas.required"] == "pass"
    assert checks["formulas.errors"] == "pass"
    assert checks["recalc"] == "pass"
    assert checks["sensitivity.center"] == "pass"
    assert "fail" not in checks.values()
    assert result["status"] in ("ok", "warn")


def test_a_typed_value_in_a_formula_cell_fails():
    spec = _dcf_spec()
    data = build_workbook(spec)
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(data))
    workbook["Model"]["B1"] = 123.0  # overwrite the formula with a value
    buffer = io.BytesIO()
    workbook.save(buffer)
    result = verify_workbook(buffer.getvalue(), spec=spec, render=False)
    checks = _checks(result)
    assert checks["formulas.required"] == "fail"
    assert result["status"] == "fail"


def test_a_missing_named_range_fails():
    spec = _dcf_spec()
    data = build_workbook(spec)
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(data))
    del workbook.defined_names["WACC"]
    buffer = io.BytesIO()
    workbook.save(buffer)
    result = verify_workbook(buffer.getvalue(), spec=spec, render=False)
    checks = _checks(result)
    assert checks["namedRanges.present"] == "fail"
    assert result["status"] == "fail"


def test_a_formula_replaced_by_a_different_formula_fails():
    spec = _dcf_spec()
    data = build_workbook(spec)
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(data))
    # Still a formula, but no longer the one the spec asked for.
    workbook["Model"]["B2"] = "=Model!B1/Inputs!B3"
    buffer = io.BytesIO()
    workbook.save(buffer)
    result = verify_workbook(buffer.getvalue(), spec=spec, render=False)
    checks = _checks(result)
    assert checks["formulas.content"] == "fail"
    assert result["status"] == "fail"


def test_a_broken_sensitivity_grid_fails_the_centre_assertion():
    spec = _dcf_spec()
    spec["sensitivity"][0]["grid"][1][1] = "=Model!B2+1"  # centre no longer matches
    data = build_workbook(spec)
    result = verify_workbook(data, spec=spec, render=False)
    assert _checks(result)["sensitivity.center"] == "fail"
    assert result["status"] == "fail"


def test_a_disabled_recalculator_is_unavailable_not_a_pass(monkeypatch):
    monkeypatch.setenv("HARNESS_WORKBOOK_RECALC", "off")
    result = verify_workbook(build_workbook(_dcf_spec()), spec=_dcf_spec(), render=False)
    assert _checks(result)["recalc"] == "unavailable"
    assert result["status"] == "warn"
    assert "recalcMethod" not in result["summary"]


def test_range_formulas_and_named_ranges_evaluate():
    spec = {
        "title": "Range fixture",
        "sheets": [
            {"name": "Inputs", "cells": {"A1": 1, "A2": 2, "A3": 3}},
            {"name": "Model", "cells": {
                "A1": "=SUM(Inputs!A1:A3)",
                "A2": "=AVERAGE(Inputs!A1:A3)",
                "A3": "=ROUND(A1/2,1)",
            }},
        ],
        "requireFormulas": ["Model!A1", "Model!A2", "Model!A3"],
    }
    result = verify_workbook(build_workbook(spec), spec=spec, render=False)
    assert _checks(result)["recalc"] == "pass"
    assert _checks(result)["formulas.required"] == "pass"


def test_if_evaluates_only_the_selected_branch():
    spec = {
        "title": "Guarded IF",
        "sheets": [
            {"name": "Inputs", "cells": {"A1": 0, "A2": 10}},
            {"name": "Model", "cells": {
                "A1": "=IF(Inputs!A1=0,0,Inputs!A2/Inputs!A1)",
                "A2": "=IF(1=0,1/0,5)",
            }},
        ],
        "requireFormulas": ["Model!A1", "Model!A2"],
    }
    result = verify_workbook(build_workbook(spec), spec=spec, render=False)
    checks = _checks(result)
    assert checks["recalc"] == "pass"
    assert checks["formulas.content"] == "pass"
    assert result["status"] in ("ok", "warn")


def test_workbook_tools_are_registered():
    registry = ToolRegistry()
    assert register_workbook_tools(registry) == ["workbook_create", "workbook_verify"]
    assert registry.get("workbook_create") is not None
    assert registry.get("workbook_verify") is not None


def test_create_registers_an_artifact_and_verify_reads_it_back(monkeypatch):
    import asyncio

    from harness.workbooks import tools as workbook_tools

    captured = {}

    class _Artifact:
        id = "art_wb"
        name = "dcf-fixture.xlsx"

    class _Service:
        def register_bytes(self, data, **kwargs):
            captured.update(kwargs)
            captured["bytes"] = data
            return _Artifact()

    monkeypatch.setattr(workbook_tools, "_service", lambda ctx: _Service())
    ctx = ToolContext(run_id="run_wb", log=lambda *_: None)

    text, payload = asyncio.run(workbook_tools.workbook_create(
        {"spec": _dcf_spec(), "filename": "dcf-fixture"}, ctx,
    ))
    assert payload["status"] == "OK"
    assert payload["artifactId"] == "art_wb"
    assert captured["mime_type"].endswith("spreadsheetml.sheet")
    assert captured["source_tool"] == "workbook_create"
    assert captured["bytes"][:2] == b"PK"

    data = captured["bytes"]
    monkeypatch.setattr(
        workbook_tools, "_read_artifact", lambda ctx, artifact_id: (data, "dcf-fixture.xlsx", object()),
    )
    text, payload = asyncio.run(workbook_tools.workbook_verify(
        {"artifactId": "art_wb", "spec": _dcf_spec(), "render": False}, ctx,
    ))
    assert payload["status"] in ("OK", "warn")
    assert payload["name"] == "dcf-fixture.xlsx"
    assert payload["summary"]["formulaCells"] >= 2
    statuses = {check["id"]: check["status"] for check in payload["checks"]}
    assert statuses["formulas.required"] == "pass"
    assert statuses["recalc"] == "pass"
    assert statuses["render"] == "warn"
    assert "Workbook verified" in text
