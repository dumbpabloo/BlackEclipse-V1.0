"""W6: the per-project working directory, its manifest and its tools."""

from __future__ import annotations

import asyncio
import os
import sqlite3
from types import SimpleNamespace

import pytest

from harness.projects.store import ProjectStore
from harness.projects.workspace import ProjectWorkspace, WorkspaceError
from harness.projects.workspace_tools import register_project_workspace_tools
from harness.tools import ToolContext, ToolRegistry


class _Store:
    def __init__(self) -> None:
        self._db = sqlite3.connect(":memory:")
        self._db.row_factory = sqlite3.Row


@pytest.fixture()
def project(tmp_path, monkeypatch):
    monkeypatch.setenv("HARNESS_WORKSPACES_DIR", str(tmp_path / "workspaces"))
    store = ProjectStore(_Store())
    record = store.create("CBRS thesis", symbols=["CBRS"], description="A test project")
    return store, record


def test_ensure_creates_the_working_tree_and_agent_file(project, tmp_path):
    store, record = project
    workspace = store.workspace
    info = workspace.ensure(record.id, run_id="run_1")
    root = tmp_path / "workspaces" / record.id
    assert root.is_dir()
    for folder in ("data", "notes", "tasks"):
        assert (root / folder).is_dir()
    assert (root / "tasks" / "run_1").is_dir()
    assert (root / "agent.md").is_file()
    assert "CBRS" in (root / "agent.md").read_text(encoding="utf-8")
    assert info["root"] == str(root)


def test_cross_thread_write_and_restart_persistence(project, tmp_path):
    store, record = project
    first = ProjectWorkspace(store, root=tmp_path / "workspaces")
    first.write(record.id, "notes/thesis.md", "Revenue grows; watch concentration.\n", run_id="run_a")

    # A second instance models another thread / a restarted process: no memory
    # is shared, only the directory and the manifest.
    second = ProjectWorkspace(store, root=tmp_path / "workspaces")
    assert "Revenue grows" in second.read(record.id, "notes/thesis.md")["text"]
    assert any(row["path"] == "notes/thesis.md" for row in second.manifest(record.id))
    assert second.manifest(record.id)[0]["originRunId"] == "run_a"


def test_append_note_and_search(project):
    store, record = project
    workspace = store.workspace
    workspace.append_note(record.id, "AAPL idea", "Services margin is the variable.", run_id="run_b")
    workspace.write(record.id, "data/prices.csv", "symbol,close\nAAPL,210\n", run_id="run_b")
    hits = workspace.search(record.id, "services margin")
    assert len(hits) == 1
    assert hits[0]["path"].startswith("notes/")
    assert workspace.search(record.id, "AAPL")[0]["path"] in ("data/prices.csv", "notes/AAPL-idea.md")


def test_path_escapes_are_refused(project):
    store, record = project
    workspace = store.workspace
    for path in ("../escape.txt", "notes/../../escape.txt", "/etc/passwd", "C:/Windows/win.ini", "a\x00b"):
        with pytest.raises(WorkspaceError) as caught:
            workspace.write(record.id, path, "nope")
        assert caught.value.code == "WORKSPACE_PATH_ESCAPE"
    # Nothing was written outside the project root.
    assert not (workspace.root.parent / "escape.txt").exists()


def test_a_symlink_that_leaves_the_root_is_refused(project, tmp_path):
    store, record = project
    workspace = store.workspace
    workspace.ensure(record.id)
    outside = tmp_path / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    link = tmp_path / "workspaces" / record.id / "notes" / "link.txt"
    try:
        os.symlink(outside, link)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks are not available on this host")
    with pytest.raises(WorkspaceError) as caught:
        workspace.read(record.id, "notes/link.txt")
    assert caught.value.code in ("WORKSPACE_PATH_ESCAPE", "WORKSPACE_NOT_FOUND")


def test_index_is_bounded_and_never_dumps_the_file(project):
    store, record = project
    workspace = store.workspace
    workspace.write(record.id, "notes/long.md", "x" * 100_000, run_id="run_c")
    block = workspace.index(record.id)
    assert len(block) <= 2_000
    assert "workspace_list" in block
    assert "x" * 900 not in block


def test_workspace_tools_write_read_and_refuse_an_escape(project):
    store, record = project
    registry = ToolRegistry()
    assert register_project_workspace_tools(registry) == [
        "project_workspace_list", "project_workspace_read", "project_workspace_write",
        "project_workspace_search", "project_workspace_note",
    ]
    async def approve(*_args, **_kwargs):
        return True

    ctx = ToolContext(
        run_id="run_tool", log=lambda *_: None, project_store=store,
        project_id=record.id,
    )
    ctx.authorize_effect = approve

    async def call(name, args):
        return await registry.execute(name, f"c_{name}", args, ctx)

    written = asyncio.run(call("project_workspace_write", {"path": "notes/tool.md", "content": "hello"}))
    assert written.ok is True, written.error
    read = asyncio.run(call("project_workspace_read", {"path": "notes/tool.md"}))
    assert read.ok is True
    assert "hello" in read.text
    escaped = asyncio.run(call("project_workspace_write", {"path": "../escape.md", "content": "no"}))
    assert "WORKSPACE_PATH_ESCAPE" in escaped.text
    assert escaped.data["status"] == "ERROR"
    outside = store.workspace.root.parent / "escape.md"
    assert not outside.exists()


def test_workspace_write_emits_a_bounded_redacted_change_event(project):
    """A project-workspace write is still a file change the chat must show."""
    store, record = project
    registry = ToolRegistry()
    register_project_workspace_tools(registry)
    events: list[tuple[str, dict]] = []

    class _Emitter:
        async def emit(self, event_type: str, data: dict) -> None:
            events.append((event_type, data))

    async def approve(*_args, **_kwargs):
        return True

    ctx = ToolContext(
        run_id="run_tool", log=lambda *_: None, project_store=store,
        project_id=record.id,
    )
    ctx.authorize_effect = approve
    ctx.emitter = _Emitter()

    async def call(name, args):
        return await registry.execute(name, f"c_{name}", args, ctx)

    created = asyncio.run(call("project_workspace_write", {
        "path": "notes/tool.py", "content": "VALUE = 1\n",
    }))
    assert created.ok is True, created.error
    changed = asyncio.run(call("project_workspace_write", {
        "path": "notes/tool.py", "content": "VALUE = 2\n",
    }))
    assert changed.ok is True, changed.error
    applied = [data for event, data in events if event == "fs.project_workspace_write"]
    assert len(applied) == 2
    assert applied[0]["toolCallId"] == "c_project_workspace_write"
    assert applied[0]["previews"][0]["op"] == "create"
    assert "+VALUE = 1" in applied[0]["previews"][0]["diff"]
    assert applied[1]["previews"][0]["op"] == "modify"
    assert "-VALUE = 1" in applied[1]["previews"][0]["diff"]
    assert "+VALUE = 2" in applied[1]["previews"][0]["diff"]
