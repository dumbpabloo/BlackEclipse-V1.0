"""The agent-authored inline notebook (`notebook_cell`).

One prompt -> the agent writes and runs a sequence of cells that render INSIDE
the chat turn, Colab-style. A cell is either a markdown note or a Python
program. Code cells run through the SAME `analysis_run` path the notebook route
and the analysis tool use - the sandbox, the per-conversation warm kernel, the
artifact collection and the `computed` provenance rule - so there is still one
execution engine.

Invariants:

* The kernel is shared with the user's own re-runs (`routers/notebook.py`): both
  key it by the conversation id and the same agent id, so a variable the agent
  defined is there when the user edits and re-runs a cell, and vice versa.
* The notebook kernel always preloads the ML stack (`NOTEBOOK_PRELOAD_HINT`), so
  importing sklearn/lightgbm/xgboost in a later cell never respawns the process
  and wipes the namespace.
* `input_files` are read by the HOST from the selected project folder only
  (path-confined, size-capped) and handed to the program as `inputs`; the
  sandbox itself still has no filesystem or network access.
* `save_model_as` copies the cell's own artifacts into
  `<project>/eclipse-models/<name>/`. Nothing else is written outside the
  run's artifact directory.
* Every cell result is a computation, never evidence.
"""

from __future__ import annotations

import copy
import csv
import io
import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Any, Optional

from .tools import ToolContext, ToolDefinition, ToolRegistry

#: The reviewed import widening for notebook cells (host-named, never the body).
NOTEBOOK_IMPORTS: tuple[str, ...] = (
    "io", "matplotlib", "plotly", "sklearn", "lightgbm", "xgboost", "joblib",
)
#: Fed to the kernel lease so its preload set always covers the ML stack. These
#: names are on `SANDBOX_QUANT_ALLOWLIST`; a missing library is skipped by the
#: guard's preload loop, never a failure.
NOTEBOOK_PRELOAD_HINT = "import sklearn, lightgbm, xgboost, statsmodels, joblib, plotly\n"
#: Both the agent tool and the user re-run route lease the kernel under this id.
NOTEBOOK_AGENT_ID = "eclipse-agent"

_CELL_ID = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_NAME = re.compile(r"[^A-Za-z0-9_-]+")
_MAX_FILE_BYTES = 20_000_000
_MAX_FILES = 5
_MAX_CSV_ROWS = 200_000
_MAX_EVENT_INPUT_CHARS = 1_500_000
_EXEC_COUNTS: dict[str, int] = {}

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "cell_type": {"type": "string", "enum": ["code", "markdown"]},
        "source": {"type": "string", "description": "Markdown text, or a Python program."},
        "cell_id": {
            "type": "string",
            "description": "Reuse an earlier cell's id to fix and re-run it in place.",
        },
        "input_files": {
            "type": "array", "items": {"type": "string"},
            "description": "Paths relative to the selected project folder (csv, json, txt).",
        },
        "save_model_as": {
            "type": "string",
            "description": "Copy this cell's saved files to <project>/eclipse-models/<name>/.",
        },
        "timeout_s": {"type": "integer", "minimum": 1, "maximum": 600},
    },
    "required": ["cell_type", "source"],
    "additionalProperties": False,
}

DESCRIPTION = (
    "Build a research notebook INSIDE the chat, like Google Colab. Use this for research, "
    "data exploration and building/training ML models. Call it once per cell: start with a "
    "markdown cell that states the plan, then small code cells (load data, explore, features, "
    "train, evaluate on held-out data, chart, save). Each code cell runs immediately in this "
    "conversation's Python kernel; variables persist across cells and later turns. Read each "
    "result: on an error, call again with the SAME cell_id and fixed source (at most 3 tries). "
    "Libraries: numpy, pandas, matplotlib, seaborn, mplfinance, plotly (plotly.graph_objects, "
    "plotly.express), scipy, statsmodels, linearmodels, sklearn, lightgbm, xgboost, shap, "
    "joblib (pymc/arviz when the Bayesian pack is installed). Matplotlib/Seaborn figures are "
    "auto-captured as transparent computed PNGs; Plotly `fig.show()` stays interactive. Use "
    "Plotly for exploration/dashboards, Seaborn/Matplotlib/Statsmodels for statistical "
    "diagnostics and mplfinance/quantstats for OHLCV tearsheets. Never auto-install ML packages in advance: if a library "
    "(e.g. scikit-learn, lightgbm, xgboost, torch) is missing, ask the user in chat first before "
    "installing it. There is no internet and no open(): get market data through `eclipse_tools`, "
    "or pass project files with input_files (then read them from `inputs['<file stem>']`). "
    "Put the cell's answer in `result`; render interactive charts with Plotly (`fig.show()`) "
    "when you need linked zoom/tooltips, otherwise draw a styled matplotlib/seaborn figure; "
    "save models with joblib.dump into the working folder, "
    "and set save_model_as to keep them in the project. "
    "Never invent data; label simulated data as simulated."
)


def _slug(value: str, fallback: str = "model") -> str:
    clean = _NAME.sub("-", value or "").strip("-")[:60]
    return clean or fallback


def _project_root() -> Optional[Path]:
    try:
        from .code.workspace import default_root  # noqa: PLC0415

        root = default_root()
    except Exception:  # noqa: BLE001 - no project selected
        return None
    return Path(root).resolve() if root else None


def notebook_context(ctx: Any) -> Any:
    """A copy of the run context that leases the SHARED notebook kernel."""
    clone = copy.copy(ctx)
    try:
        clone.agent_id = NOTEBOOK_AGENT_ID
    except Exception:  # noqa: BLE001
        pass
    return clone


def read_input_files(paths: list[str]) -> tuple[dict[str, Any], list[str]]:
    """Read project files host-side. Returns (inputs, problems)."""
    root = _project_root()
    inputs: dict[str, Any] = {}
    problems: list[str] = []
    if not paths:
        return inputs, problems
    if root is None:
        return inputs, ["no project folder is selected, so files can't be read"]
    for raw in paths[:_MAX_FILES]:
        target = (root / str(raw)).resolve()
        if root not in target.parents and target != root:
            problems.append(f"{raw}: outside the project folder")
            continue
        if not target.is_file():
            problems.append(f"{raw}: not found")
            continue
        if target.stat().st_size > _MAX_FILE_BYTES:
            problems.append(f"{raw}: larger than 20 MB")
            continue
        name = _slug(target.stem, "data").replace("-", "_")
        text = target.read_text(encoding="utf-8", errors="replace")
        suffix = target.suffix.lower()
        try:
            if suffix == ".csv":
                rows = list(csv.DictReader(io.StringIO(text)))
                if len(rows) > _MAX_CSV_ROWS:
                    problems.append(f"{raw}: truncated to {_MAX_CSV_ROWS} rows")
                    rows = rows[:_MAX_CSV_ROWS]
                inputs[name] = rows
            elif suffix == ".json":
                inputs[name] = json.loads(text)
            else:
                inputs[name] = text
        except Exception as exc:  # noqa: BLE001 - a bad file is reported, not fatal
            problems.append(f"{raw}: could not be read ({exc.__class__.__name__})")
    return inputs, problems


def save_model_files(output_dir: Optional[Path], artifacts: list[Any], name: str,
                     source: str, outputs: dict[str, Any]) -> Optional[str]:
    """Copy this cell's artifacts into the project's `eclipse-models/<name>/`."""
    root = _project_root()
    if root is None or output_dir is None:
        return None
    dest = root / "eclipse-models" / _slug(name)
    dest.mkdir(parents=True, exist_ok=True)
    for ref in artifacts:
        file_name = str((ref or {}).get("name") or "") if isinstance(ref, dict) else ""
        src = (Path(output_dir) / file_name).resolve()
        if file_name and src.is_file() and Path(output_dir).resolve() in src.parents:
            shutil.copy2(src, dest / src.name)
    (dest / "cell.py").write_text(source, encoding="utf-8")
    (dest / "outputs.json").write_text(
        json.dumps(outputs, default=str, indent=2)[:2_000_000], encoding="utf-8",
    )
    return str(dest)


def _cell_payload(ctx: Any, cell_id: str, cell_type: str, source: str,
                  extra: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": cell_id,
        "chatId": str(getattr(ctx, "session_id", "") or ""),
        "cellType": cell_type,
        "source": source,
        "language": "python",
        "author": "agent",
        "groupId": str(getattr(ctx, "run_id", "") or ""),
        "provenance": "computed",
        "outputs": {},
        "artifacts": [],
        **extra,
    }


async def notebook_cell(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    from .analysis_tools import _artifacts_dir, analysis_run  # noqa: PLC0415
    from .code.tools import emit_code_event  # noqa: PLC0415

    cell_type = "markdown" if args.get("cell_type") == "markdown" else "code"
    source = str(args.get("source") or "")[:20_000]
    cell_id = str(args.get("cell_id") or "")
    if not _CELL_ID.match(cell_id):
        cell_id = f"nb_{uuid.uuid4().hex[:16]}"
    if not source.strip():
        return "A cell needs some source.", {"status": "refused", "cellId": cell_id}

    if cell_type == "markdown":
        cell = _cell_payload(ctx, cell_id, "markdown", source, {"status": "ok"})
        await emit_code_event(ctx, "notebook.cell", {"cell": cell})
        return f"Added note {cell_id}.", {"status": "ok", "cellId": cell_id}

    inputs, problems = read_input_files(list(args.get("input_files") or []))
    nctx = notebook_context(ctx)
    await emit_code_event(ctx, "notebook.cell", {
        "cell": _cell_payload(ctx, cell_id, "code", source, {"status": "running"}),
    })
    text, data = await analysis_run(
        {
            "source": source,
            "inputs": inputs,
            "purpose": "a notebook cell Eclipse wrote",
            "timeout_s": int(args.get("timeout_s") or 120),
        },
        nctx,
        extra_imports=NOTEBOOK_IMPORTS,
        persist_namespace=True,
        kernel_source=NOTEBOOK_PRELOAD_HINT + source,
    )
    data = data if isinstance(data, dict) else {}
    status = str(data.get("status") or "failed")
    outputs = data.get("outputs") if isinstance(data.get("outputs"), dict) else {}
    refs = data.get("artifacts") if isinstance(data.get("artifacts"), list) else []

    saved: Optional[str] = None
    if status == "ok" and args.get("save_model_as"):
        try:
            saved = save_model_files(_artifacts_dir(nctx), refs, str(args["save_model_as"]),
                                     source, outputs)
        except Exception as exc:  # noqa: BLE001 - a failed copy is reported
            problems.append(f"saving the model failed ({exc.__class__.__name__})")

    key = str(getattr(ctx, "session_id", "") or getattr(ctx, "run_id", ""))
    _EXEC_COUNTS[key] = _EXEC_COUNTS.get(key, 0) + 1
    try:
        from .routers.notebook import _entries  # noqa: PLC0415

        artifacts = _entries(str(getattr(nctx, "run_id", "")), refs)
    except Exception:  # noqa: BLE001
        artifacts = []
    error = None if status == "ok" else text
    if problems:
        note = "; ".join(problems)
        error = f"{error}\n{note}" if error else None
        outputs = {**outputs, "_notes": note}
    extra: dict[str, Any] = {
        "status": status if status in ("ok", "failed", "refused", "timed_out") else "failed",
        "executionCount": _EXEC_COUNTS[key],
        "durationMs": data.get("durationMs") or 0,
        "outputs": outputs,
        "artifacts": artifacts,
        "figure": data.get("figure"),
        "error": error,
    }
    if saved:
        extra["savedTo"] = saved
    if inputs and len(json.dumps(inputs, default=str)) <= _MAX_EVENT_INPUT_CHARS:
        extra["inputs"] = inputs
    await emit_code_event(ctx, "notebook.cell", {
        "cell": _cell_payload(ctx, cell_id, "code", source, extra),
    })

    reply = f"Cell {cell_id} [{status}]. {text}"
    if problems:
        reply += "\nNotes: " + "; ".join(problems)
    if saved:
        reply += f"\nSaved to {saved}"
    return reply, {"status": status, "cellId": cell_id, "outputs": outputs, "savedTo": saved}


def register_notebook_tools(registry: ToolRegistry) -> list[str]:
    registry.register(ToolDefinition(
        name="notebook_cell",
        description=DESCRIPTION,
        input_schema=SCHEMA,
        handler=notebook_cell,
        permission="read", risk="low", timeout_ms=660_000,
    ))
    return ["notebook_cell"]


__all__ = [
    "NOTEBOOK_AGENT_ID",
    "NOTEBOOK_IMPORTS",
    "NOTEBOOK_PRELOAD_HINT",
    "notebook_cell",
    "notebook_context",
    "read_input_files",
    "register_notebook_tools",
    "save_model_files",
]
