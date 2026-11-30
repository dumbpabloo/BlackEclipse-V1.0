"""Live workbook creation and independent verification (W10).

`build_workbook` writes a real `.xlsx` from a small, typed spec: literal cells,
formulas, named ranges and explicit sensitivity grids. `verify_workbook` reads the
file back and checks what the writer cannot: formula presence, an error scan, a
deterministic recalculation by the mini evaluator, a sensitivity centre equal to
its model value, and a render when LibreOffice is available.

No result is stored on the workbook as a cached number. A value the user sees is
either a live formula or an input; the verifier recomputes it.
"""

from __future__ import annotations

import io
import os
from typing import Any, Optional

from .formula import FormulaError, WorkbookModel, _col_index, normalize_ref

MAX_FORMULA_CELLS = 20_000
MAX_SHEETS = 32
_ERRORS = ("#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#N/A", "#NUM!", "#NULL!")


class WorkbookError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _openpyxl() -> Any:
    try:
        import openpyxl  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        raise WorkbookError("XLSX_LIBRARY_MISSING", "openpyxl is not installed") from exc
    return openpyxl


def _split_ref(value: str, default_sheet: str = "") -> tuple[str, str]:
    text = str(value or "").strip().replace("$", "")
    if "!" in text:
        sheet, _, ref = text.rpartition("!")
        return sheet, normalize_ref(ref)
    return default_sheet, normalize_ref(text)


def _norm_spec(spec: Any) -> dict[str, Any]:
    if not isinstance(spec, dict):
        raise WorkbookError("WORKBOOK_SPEC_REQUIRED", "a workbook spec object is required")
    sheets = spec.get("sheets")
    if not isinstance(sheets, list) or not sheets:
        raise WorkbookError("WORKBOOK_SHEETS_REQUIRED", "the spec needs at least one sheet")
    if len(sheets) > MAX_SHEETS:
        raise WorkbookError("WORKBOOK_TOO_LARGE", f"at most {MAX_SHEETS} sheets are supported")
    return spec


def build_workbook(spec: Any) -> bytes:
    """Build a real .xlsx from the typed spec. Deterministic except for file metadata."""
    spec = _norm_spec(spec)
    openpyxl = _openpyxl()
    from openpyxl.styles import Font  # noqa: PLC0415
    from openpyxl.workbook.defined_name import DefinedName  # noqa: PLC0415

    workbook = openpyxl.Workbook()
    workbook.remove(workbook.active)
    formula_cells = 0
    input_refs = {str(ref) for ref in (spec.get("inputs") or [])}

    for sheet_spec in spec["sheets"]:
        name = str(sheet_spec.get("name") or "").strip()
        if not name:
            raise WorkbookError("WORKBOOK_SHEET_NAME", "every sheet needs a name")
        sheet = workbook.create_sheet(name[:31])
        cells = sheet_spec.get("cells") or {}
        if not isinstance(cells, dict):
            raise WorkbookError("WORKBOOK_CELLS_INVALID", f"sheet {name!r} cells must be an object")
        for ref, value in cells.items():
            cell = sheet[str(ref)]
            cell.value = value
            if isinstance(value, str) and value.startswith("="):
                formula_cells += 1
                if formula_cells > MAX_FORMULA_CELLS:
                    raise WorkbookError("WORKBOOK_TOO_LARGE", "too many formula cells")
            elif f"{name}!{ref}" in input_refs or str(ref) in input_refs:
                cell.font = Font(color="1D4ED8")
        sheet.sheet_view.showGridLines = True

    for item in spec.get("sensitivity") or []:
        sheet_name = str(item.get("sheet") or "Sensitivity")
        if sheet_name not in workbook.sheetnames:
            workbook.create_sheet(sheet_name[:31])
        sheet = workbook[sheet_name]
        top_left = str(item.get("topLeft") or "B2")
        grid = item.get("grid")
        if not isinstance(grid, list) or not grid:
            raise WorkbookError("WORKBOOK_SENSITIVITY_INVALID", "a sensitivity grid is required")
        _, coord = _split_ref(top_left, sheet_name)
        first_col, start_row = _split_coord(coord)
        for row_offset, row in enumerate(grid):
            if not isinstance(row, list):
                raise WorkbookError("WORKBOOK_SENSITIVITY_INVALID", "each grid row must be a list")
            for col_offset, value in enumerate(row):
                cell = sheet.cell(
                    row=int(start_row) + row_offset,
                    column=first_col + col_offset,
                    value=value,
                )
                if isinstance(value, str) and value.startswith("="):
                    formula_cells += 1
                elif value is not None:
                    cell.font = Font(color="1D4ED8")

    for name, ref in (spec.get("namedRanges") or {}).items():
        clean = str(name or "").strip()
        if not clean:
            continue
        try:
            workbook.defined_names[clean] = DefinedName(clean, attr_text=str(ref))
        except Exception as exc:  # noqa: BLE001
            raise WorkbookError("WORKBOOK_NAMED_RANGE_INVALID", f"{clean}: {exc}") from exc

    try:
        workbook.calculation.fullCalcOnLoad = True
        workbook.calculation.forceFullCalc = True
    except Exception:  # noqa: BLE001
        pass
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _split_coord(coord: str) -> tuple[int, int]:
    import re  # noqa: PLC0415

    match = re.match(r"^([A-Za-z]{1,3})(\d+)$", str(coord))
    if not match:
        raise WorkbookError("WORKBOOK_CELL_INVALID", f"invalid cell {coord!r}")
    return _col_index(match.group(1)), int(match.group(2))


def _model_from_spec(spec: dict[str, Any]) -> WorkbookModel:
    model = WorkbookModel()
    for sheet_spec in spec.get("sheets") or []:
        name = str(sheet_spec.get("name") or "")
        for ref, value in (sheet_spec.get("cells") or {}).items():
            model.set(name, str(ref), value)
    for item in spec.get("sensitivity") or []:
        sheet = str(item.get("sheet") or "Sensitivity")
        top_left = str(item.get("topLeft") or "B2")
        _, coord = _split_ref(top_left, sheet)
        first_col, row = _split_coord(coord)
        for row_offset, values in enumerate(item.get("grid") or []):
            for col_offset, value in enumerate(values or []):
                from .formula import _col_name  # noqa: PLC0415

                model.set(
                    sheet,
                    f"{_col_name(first_col + col_offset)}{int(row) + row_offset}",
                    value,
                )
    for name, ref in (spec.get("namedRanges") or {}).items():
        model.named_ranges[str(name)] = str(ref)
    return model


def verify_workbook(
    data: bytes,
    *,
    spec: Optional[dict[str, Any]] = None,
    render: bool = True,
    recalc: Optional[bool] = None,
) -> dict[str, Any]:
    """Read a workbook back and verify its live-model contract."""
    checks: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    summary: dict[str, Any] = {"bytes": len(data)}

    def check(ident: str, status: str, detail: str) -> None:
        checks.append({"id": ident, "status": status, "detail": detail})

    if not data:
        check("workbook", "fail", "the file is empty")
        return _result("fail", checks, images, summary)
    try:
        openpyxl = _openpyxl()
        workbook = openpyxl.load_workbook(io.BytesIO(data), data_only=False)
        cached = openpyxl.load_workbook(io.BytesIO(data), data_only=True)
    except Exception as exc:  # noqa: BLE001
        check("workbook.open", "fail", f"the workbook could not be opened: {exc}")
        return _result("fail", checks, images, summary)

    check("workbook.open", "pass", f"{len(workbook.sheetnames)} sheet(s)")
    summary["sheets"] = list(workbook.sheetnames)

    formula_cells: list[str] = []
    error_cells: list[str] = []
    literal_errors: list[str] = []
    for sheet in workbook.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                if cell.data_type == "f":
                    formula_cells.append(f"{sheet.title}!{cell.coordinate}")
                if isinstance(cell.value, str) and any(marker in cell.value for marker in _ERRORS):
                    literal_errors.append(f"{sheet.title}!{cell.coordinate}={cell.value}")
    summary["formulaCells"] = len(formula_cells)
    check("formulas.present", "pass" if formula_cells else "warn",
          f"{len(formula_cells)} formula cell(s)" if formula_cells else "the workbook has no formulas")
    if literal_errors:
        check("formulas.errors", "fail", f"error values: {', '.join(literal_errors[:5])}")
    else:
        check("formulas.errors", "pass", "no error values")

    expected_formulas: dict[tuple[str, str], str] = {}
    if spec:
        for sheet_spec in spec.get("sheets") or []:
            sheet_name = str(sheet_spec.get("name") or "")
            for ref, value in (sheet_spec.get("cells") or {}).items():
                if isinstance(value, str) and value.startswith("="):
                    expected_formulas[(sheet_name, normalize_ref(str(ref)))] = value
        for item in spec.get("sensitivity") or []:
            sheet_name = str(item.get("sheet") or "Sensitivity")
            _, coord = _split_ref(str(item.get("topLeft") or "B2"), sheet_name)
            first_col, row = _split_coord(coord)
            from .formula import _col_name  # noqa: PLC0415

            for row_offset, values in enumerate(item.get("grid") or []):
                for col_offset, value in enumerate(values or []):
                    if isinstance(value, str) and value.startswith("="):
                        expected_formulas[(
                            sheet_name,
                            f"{_col_name(first_col + col_offset)}{int(row) + row_offset}",
                        )] = value
        mismatched = []
        for (sheet_name, coordinate), formula in expected_formulas.items():
            sheet = workbook[sheet_name] if sheet_name in workbook.sheetnames else None
            cell = sheet[coordinate] if sheet is not None else None
            if cell is None or str(cell.value or "").replace(" ", "") != formula.replace(" ", ""):
                mismatched.append(f"{sheet_name}!{coordinate}")
        if mismatched:
            check("formulas.content", "fail", "formula text differs from the spec: " + ", ".join(mismatched[:8]))
        elif expected_formulas:
            check("formulas.content", "pass", f"{len(expected_formulas)} formula cell(s) match the spec")

    if spec:
        expected_names = {
            str(name): str(ref) for name, ref in (spec.get("namedRanges") or {}).items() if str(name or "").strip()
        }
        if expected_names:
            actual_names = {str(name) for name in workbook.defined_names.keys()}
            missing_names = [name for name in expected_names if name not in actual_names]
            if missing_names:
                check("namedRanges.present", "fail", "missing named range(s): " + ", ".join(missing_names[:8]))
            else:
                check("namedRanges.present", "pass", f"{len(expected_names)} named range(s)")

    if spec:
        required = [str(item) for item in (spec.get("requireFormulas") or [])]
        if not required:
            for sheet_spec in spec.get("sheets") or []:
                for ref, value in (sheet_spec.get("cells") or {}).items():
                    if isinstance(value, str) and value.startswith("="):
                        required.append(f"{sheet_spec.get('name')}!{ref}")
        missing = []
        for ref in required:
            sheet_name, coordinate = _split_ref(ref, workbook.sheetnames[0])
            sheet = workbook[sheet_name] if sheet_name in workbook.sheetnames else None
            cell = sheet[coordinate] if sheet is not None else None
            if cell is None or not (isinstance(cell.value, str) and cell.value.startswith("=")):
                missing.append(f"{sheet_name}!{coordinate}")
        if missing:
            check("formulas.required", "fail", "typed value where a formula is required: " + ", ".join(missing[:8]))
        else:
            check("formulas.required", "pass", f"{len(required)} required formula cell(s)")

    # Recalculate from the spec without trusting the file's cached values.
    do_recalc = recalc is not False and (os.environ.get("HARNESS_WORKBOOK_RECALC") or "").strip().lower() not in ("0", "off", "false", "no")
    recalculated: dict[str, Any] = {}
    if not do_recalc:
        check("recalc", "unavailable", "recalculation was disabled by the caller")
    elif spec:
        model = _model_from_spec(spec)
        failures: list[str] = []
        for ref in list(model.cells):
            sheet, coordinate = ref
            try:
                recalculated[f"{sheet}!{coordinate}"] = model.value(sheet, coordinate)
            except FormulaError as exc:
                failures.append(f"{sheet}!{coordinate}: {exc.code}: {exc.message}")
        if failures:
            check("recalc", "fail", "formula evaluation failed: " + "; ".join(failures[:5]))
        else:
            check("recalc", "pass", f"mini evaluator computed {len(recalculated)} cell(s)")
            summary["recalcMethod"] = "mini"
    else:
        check("recalc", "warn", "no spec was supplied, so formulas could not be recalculated")

    sensitivity_results: list[dict[str, Any]] = []
    if spec:
        model = _model_from_spec(spec)
        for item in spec.get("sensitivity") or []:
            sheet = str(item.get("sheet") or "Sensitivity")
            center = str(item.get("center") or "")
            expected = item.get("expected")
            if not center:
                check("sensitivity.center", "fail", "a sensitivity grid needs a `center` cell")
                continue
            sheet_name, center_ref = _split_ref(center, sheet)
            try:
                center_value = model.value(sheet_name, center_ref)
            except FormulaError as exc:
                check("sensitivity.center", "fail", f"centre {center!r} could not be evaluated: {exc.code}")
                continue
            if isinstance(expected, str) and expected.startswith("="):
                try:
                    expected_value = FormulaParserProxy(sheet_name, model).parse(expected[1:])
                except FormulaError as exc:
                    check("sensitivity.center", "fail", f"expected formula failed: {exc.code}")
                    continue
            elif isinstance(expected, (int, float)) and not isinstance(expected, bool):
                expected_value = float(expected)
            elif isinstance(expected, str):
                # A cell reference such as Model!B10.
                try:
                    exp_sheet, exp_ref = _split_ref(expected, sheet_name)
                    expected_value = model.value(exp_sheet, exp_ref)
                except FormulaError as exc:
                    check("sensitivity.center", "fail", f"expected reference failed: {exc.code}")
                    continue
            else:
                check("sensitivity.center", "warn", "no expected value was supplied")
                continue
            tolerance = float(item.get("tolerance") or 1e-6)
            try:
                difference = abs(float(center_value) - float(expected_value))
            except (TypeError, ValueError):
                check("sensitivity.center", "fail", "centre/expected are not numeric")
                continue
            if difference <= tolerance:
                check("sensitivity.center", "pass", f"{center} = {center_value} (expected {expected_value})")
                sensitivity_results.append({"center": center, "value": center_value, "expected": expected_value, "ok": True})
            else:
                check("sensitivity.center", "fail",
                      f"{center} = {center_value}, expected {expected_value} (delta {difference:.6g})")
                sensitivity_results.append({"center": center, "value": center_value, "expected": expected_value, "ok": False})
    summary["sensitivity"] = sensitivity_results

    if render:
        try:
            from ..document_intelligence.render import render_page, renderer_available  # noqa: PLC0415

            if not renderer_available("xlsx"):
                check("render", "unavailable", "LibreOffice is not installed, so the workbook cannot be rendered")
            else:
                rendered = render_page(data, kind="xlsx", page_index=0, name="workbook.xlsx")
                check("render", "pass", f"rendered page 1 ({rendered.width}x{rendered.height})")
                images.append({"page": 1, "width": rendered.width, "height": rendered.height,
                               "method": rendered.method, "bytes": len(rendered.data)})
        except Exception as exc:  # noqa: BLE001
            check("render", "unavailable", f"the workbook could not be rendered: {exc}")
    else:
        check("render", "warn", "render was disabled by the caller")

    return _result(_status(checks), checks, images, summary)


def _status(checks: list[dict[str, Any]]) -> str:
    statuses = {check["status"] for check in checks}
    if "fail" in statuses:
        return "fail"
    if "warn" in statuses or "unavailable" in statuses:
        return "warn"
    return "ok"


def _result(status: str, checks: list[dict[str, Any]], images: list[dict[str, Any]], summary: dict[str, Any]) -> dict[str, Any]:
    return {"status": status, "checks": checks, "images": images, "summary": summary}


class FormulaParserProxy:
    """One-call parser over a model (keeps the import local to the verifier)."""

    def __init__(self, sheet: str, model: WorkbookModel) -> None:
        self.sheet = sheet
        self.model = model

    def parse(self, text: str) -> Any:
        from .formula import FormulaParser  # noqa: PLC0415

        return FormulaParser(text, sheet=self.sheet, model=self.model).parse()


__all__ = ["WorkbookError", "build_workbook", "verify_workbook"]
