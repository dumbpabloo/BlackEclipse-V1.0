"""The agent-authored inline notebook tool (`notebook_cell`)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from harness import notebook_tools as nt
from harness.code.quant_imports import SANDBOX_QUANT_ALLOWLIST
from harness.tools import ToolContext


@pytest.fixture()
def project(tmp_path, monkeypatch):
    monkeypatch.setattr(nt, "_project_root", lambda: tmp_path.resolve())
    return tmp_path


def test_input_files_are_confined_to_the_project(project):
    (project / "prices.csv").write_text("date,close\n2026-01-01,10\n2026-01-02,11\n", encoding="utf-8")
    inputs, problems = nt.read_input_files(["prices.csv", "../secret.txt", "missing.csv"])
    assert inputs["prices"] == [{"date": "2026-01-01", "close": "10"}, {"date": "2026-01-02", "close": "11"}]
    assert any("outside the project" in p for p in problems)
    assert any("not found" in p for p in problems)


def test_save_model_copies_only_the_cells_artifacts(project, tmp_path):
    out = tmp_path / "artifacts"
    out.mkdir()
    (out / "model.joblib").write_bytes(b"x")
    saved = nt.save_model_files(out, [{"name": "model.joblib"}, {"name": "../escape"}],
                                "My Model!", "result = 1", {"auc": 0.7})
    dest = Path(saved)
    assert dest == project.resolve() / "eclipse-models" / "My-Model"
    assert (dest / "model.joblib").read_bytes() == b"x"
    assert json.loads((dest / "outputs.json").read_text())["auc"] == 0.7


def test_notebook_kernel_shares_the_route_agent_id():
    ctx = ToolContext(run_id="r1", log=lambda *_: None, session_id="chat1", agent_id="other")
    clone = nt.notebook_context(ctx)
    assert clone.agent_id == nt.NOTEBOOK_AGENT_ID
    assert ctx.agent_id == "other"


def test_ml_stack_is_preloadable():
    for name in ("sklearn", "lightgbm", "xgboost"):
        assert name in SANDBOX_QUANT_ALLOWLIST
        assert name in nt.NOTEBOOK_PRELOAD_HINT


def test_markdown_cell_emits_an_inline_cell_event():
    events: list[tuple[str, dict]] = []
    ctx = ToolContext(run_id="r1", log=lambda kind, data=None: events.append((kind, data)),
                      session_id="chat1")
    text, data = asyncio.run(nt.notebook_cell({"cell_type": "markdown", "source": "# Plan"}, ctx))
    assert data["status"] == "ok"
    kind, payload = events[-1]
    assert kind == "notebook.cell"
    cell = payload["cell"]
    assert cell["cellType"] == "markdown" and cell["groupId"] == "r1" and cell["author"] == "agent"
