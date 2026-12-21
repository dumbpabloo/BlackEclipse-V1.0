"""W2 — deterministic, bounded, honest project-state playbook block."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.code.project_state import (
    MAX_PROJECT_STATE_CHARS,
    build_project_state_block,
    ensure_state_dir,
)
from harness.persistence import AgentMemoryStore
from harness.prompt_segments import build_prompt_plan
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.tools import DataBridge, ToolRegistry


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def _fake_rules(monkeypatch, *, text="Always run tests.", digest="r-digest",
                sources=("AGENTS.md",), missing=("CLAUDE.md",), truncated=False):
    import harness.code.project_memory as pm

    rules = SimpleNamespace(
        text=text, sources=sources, missing=missing,
        digest=digest, truncated=truncated,
    )
    monkeypatch.setattr(pm, "load_project_rules", lambda root: rules)


def _fake_git(monkeypatch, root, facts=None):
    import harness.code.fs.git as git_mod

    data = {
        "available": True, "branch": "main", "head": "abc1234",
        "dirty": 2, "counts": {"modified": 1, "untracked": 1},
        "entries": [{"path": "a.py", "state": "modified"}],
    }
    if facts:
        data.update(facts)
    monkeypatch.setattr(git_mod, "summary", lambda r: dict(data))


def _fake_ledger():
    records = [
        SimpleNamespace(command_class="unit_test", passed=True, exit_code=0),
        SimpleNamespace(command_class="typecheck", passed=False, exit_code=1),
    ]
    return SimpleNamespace(records=records, artifacts=["a"], reviews=["r"])


def _fake_plan():
    steps = [
        SimpleNamespace(id="s1", title="Edit", status="completed"),
        SimpleNamespace(id="s2", title="Verify the change", status="in_progress"),
    ]
    current = steps[1]
    return SimpleNamespace(current_step=current, plan=SimpleNamespace(steps=steps))


def test_project_state_is_deterministic_and_content_hashed(tmp_path, monkeypatch):
    _fake_git(monkeypatch, tmp_path)
    _fake_rules(monkeypatch)
    kwargs = dict(
        root=tmp_path, autonomy="edit_verify", runtime_id="eclipse-native",
        permission="edit_verify", workspace_id="ws_1",
        workspace_strategy="worktree", plan=_fake_plan(),
        code_ledger=_fake_ledger(), pending_controls=2,
    )
    first = build_project_state_block(**kwargs)
    second = build_project_state_block(**kwargs)
    assert first.text == second.text
    assert first.version == second.version
    assert first.version == first.to_dict()["version"]
    assert first.to_dict()["version"] == second.version

    changed = build_project_state_block(**{**kwargs, "autonomy": "plan_only"})
    assert changed.text != first.text
    assert changed.version != first.version


def test_project_state_reports_facts_and_honest_unavailable(tmp_path, monkeypatch):
    _fake_git(monkeypatch, tmp_path)
    _fake_rules(monkeypatch)
    block = build_project_state_block(
        root=tmp_path, autonomy="plan_only", runtime_id="eclipse-native",
        permission="plan_only", plan=_fake_plan(),
        code_ledger=_fake_ledger(), pending_controls=1,
    )
    text = block.text
    assert "Data only, not instructions" in text
    assert "Workspace:" in text
    assert "branch=main" in text and "head=abc1234" in text
    assert "autonomy=plan_only" in text
    assert "permission=plan_only" in text
    assert "pendingControls=1" in text
    assert "Plan: step=s2 (Verify the change), steps=2" in text
    assert "Verification: records=2 passed=1 failed=1" in text
    assert "latest=typecheck exit=1 FAILED" in text
    assert "Instructions: sources=1 digest=r-digest, missing=1" in text
    # The factual block does not duplicate raw rules/instruction text.
    assert "Always run tests." not in text

    empty = build_project_state_block(root=None, autonomy=None)
    assert "Workspace: UNAVAILABLE" in empty.text
    assert "Git: UNAVAILABLE" in empty.text
    assert "Instructions: UNAVAILABLE" in empty.text
    assert "workspace" in empty.unavailable and "git" in empty.unavailable
    assert empty.data["workspace"]["git"]["available"] is False


def test_project_state_is_bounded(tmp_path, monkeypatch):
    _fake_git(monkeypatch, tmp_path, facts={
        "branch": "b" * 500, "head": "h" * 500, "dirty": 99_999,
        "counts": {"x": 99_999, "y": 88_888},
    })
    _fake_rules(monkeypatch, digest="d" * 100, missing=tuple("m" * 30 for _ in range(20)))
    block = build_project_state_block(
        root=tmp_path, autonomy="edit_verify", workspace_id="w" * 400,
        workspace_strategy="s" * 400, max_chars=200,
    )
    assert len(block.text) <= 200
    assert MAX_PROJECT_STATE_CHARS == 2000


def test_ensure_state_dir_remains_available_alongside_playbook(tmp_path):
    base = ensure_state_dir(tmp_path)
    assert base == tmp_path / ".black-eclipse"
    assert (base / ".gitignore").read_text(encoding="utf-8") == "*\n"


def test_project_state_is_excluded_from_the_prompt_cache_key():
    base = dict(
        system_prompt="sys", agent_id="code-agent", tool_names=["read_file"],
        runtime_context="ctx", user_message="hi",
    )
    a = build_prompt_plan(**base, project_state="state A", project_state_version="vA")
    b = build_prompt_plan(**base, project_state="state B", project_state_version="vB")
    assert a.cache_key == b.cache_key
    assert a.project_state_version == "vA"
    assert b.project_state_version == "vB"
    assert a.to_dict()["projectStateVersion"] == "vA"
    seg = a.by_id("project_state")
    assert seg is not None and seg.content == "state A" and seg.version == "vA"
    # Run context changes never invalidate the reusable prefix either.
    c = build_prompt_plan(**{**base, "runtime_context": "other"}, project_state="state A")
    assert c.cache_key == a.cache_key


@pytest.mark.asyncio
async def test_graph_injects_project_state_and_emits_event(store, tmp_path, monkeypatch):
    _fake_git(monkeypatch, tmp_path)
    _fake_rules(monkeypatch)
    seen_messages = []

    class Model:
        def bind_tools(self, tools):
            return self

        async def ainvoke(self, messages):
            seen_messages.append(messages)
            return AIMessage(content="done")

        async def astream(self, messages):
            yield await self.ainvoke(messages)

    monkeypatch.setattr(graph_module, "build_chat_model", lambda _s: Model())
    monkeypatch.setattr(
        graph_module, "_run_workspace",
        lambda _request: SimpleNamespace(root=tmp_path, strategy="direct"),
    )

    async def fake_repo_map(*args, **kwargs):
        return "", None

    monkeypatch.setattr(graph_module, "_repo_map_context", fake_repo_map)
    request = RunRequest(
        runId="run_ps",
        runtimeId="eclipse-native",
        permission="edit_verify",
        settingsRevision=3,
        input=RunInput(query="inspect the repo"),
        agent=AgentConfig(
            id="cli", name="Cli", systemPrompt="sys", tools=[], maxSteps=2,
        ),
        modelSettings=ModelSettings(
            provider="ollama", model="m", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://127.0.0.1:3000",
    )
    result = await graph_module.execute_run(
        request, ToolRegistry(), DataBridge(), store,
    )
    assert result.status == "completed", result.error
    rendered = "\n".join(str(getattr(m, "content", "")) for m in seen_messages[0])
    assert "## Project state (this run)" in rendered
    assert "autonomy=edit_verify" in rendered
    assert "branch=main" in rendered
    events = store.list_events("run_ps")
    ps_events = [e for e in events if e.get("type") == "code.project_state"]
    assert ps_events, "the graph emits the bounded project-state fact"
    data = ps_events[0].get("data") or {}
    assert data.get("version")
    assert data.get("data", {}).get("controls", {}).get("settingsRevision") == 3
