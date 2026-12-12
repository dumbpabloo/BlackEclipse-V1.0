"""Run introspection: one record answers status, stop reason, usage and artifacts."""

from __future__ import annotations

import os
import tempfile
import uuid
from types import SimpleNamespace

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-run-status-"), "agent-memory.db"),
)
os.environ.setdefault(
    "HARNESS_ARTIFACT_ROOT",
    os.path.join(tempfile.mkdtemp(prefix="be-run-status-files-"), "artifacts"),
)

from fastapi.testclient import TestClient  # noqa: E402

from harness.main import app, service  # noqa: E402
from harness.persistence import AgentMemoryStore  # noqa: E402
from harness.run_introspection import build_run_report  # noqa: E402


class _Artifacts:
    def list(self, _query):
        return SimpleNamespace(artifacts=[
            SimpleNamespace(
                id="art_1", name="Goal report.md", category=SimpleNamespace(value="document"),
                size_bytes=123,
            )
        ])


class _Task:
    id = "task_1"
    status = SimpleNamespace(value="COMPLETED")
    error = None
    error_class = None
    retry_count = 1
    progress = 100


class _TaskStore:
    def task_id_for_run(self, _run_id):
        return "task_1"


class _Tasks:
    _store = _TaskStore()

    def get_task(self, task_id):
        assert task_id == "task_1"
        return _Task()


def _store(tmp_path) -> AgentMemoryStore:
    return AgentMemoryStore(str(tmp_path / "agent-memory.db"))


def test_a_failed_run_names_its_stop_reason_and_usage(tmp_path):
    store = _store(tmp_path)
    run_id = "run_status_" + uuid.uuid4().hex[:8]
    store.create_run(run_id, "eclipse-agent", {"query": "x"})
    store.update_run(
        run_id, status="failed",
        error={"code": "TRUNCATED", "message": "the final answer was cut off"},
        modelSteps=7, toolCalls=12, toolErrors=1,
        promptTokens=900, completionTokens=300, totalTokens=1200,
        startedAt="2026-12-12T17:00:00+00:00",
        finishedAt="2026-12-12T17:01:30+00:00",
    )
    report = build_run_report(run_id, store)
    assert report["status"] == "failed"
    assert report["stopReason"]["code"] == "TRUNCATED"
    assert report["usage"]["modelSteps"] == 7
    assert report["usage"]["totalTokens"] == 1200
    assert report["usage"]["wallClockMs"] == 90_000
    assert report["answer"]["truncated"] is True


def test_an_explicit_truncation_event_is_visible_even_on_a_completed_row(tmp_path):
    store = _store(tmp_path)
    run_id = "run_status_" + uuid.uuid4().hex[:8]
    store.create_run(run_id, "eclipse-agent", {"query": "x"})
    store.update_run(run_id, status="completed", output="Verdict: keep it.")
    store.append_event(
        run_id, "answer.truncated", 1, {"reason": "finish_reason:length"},
    )
    report = build_run_report(run_id, store)
    assert report["stopReason"]["code"] == "TRUNCATED"
    assert report["answer"]["truncated"] is True


def test_the_report_joins_the_task_and_artifact_records(tmp_path):
    store = _store(tmp_path)
    run_id = "run_status_" + uuid.uuid4().hex[:8]
    store.create_run(run_id, "eclipse-agent", {"query": "x"})
    store.update_run(run_id, status="completed", output="A finished answer.")
    report = build_run_report(
        run_id, store, task_manager=_Tasks(), artifacts_service=_Artifacts(),
    )
    assert report["task"]["taskId"] == "task_1"
    assert report["task"]["status"] == "COMPLETED"
    assert report["artifacts"][0]["id"] == "art_1"


def test_an_unknown_run_is_none(tmp_path):
    store = _store(tmp_path)
    assert build_run_report("run_missing", store) is None


client = TestClient(app)


def test_the_status_route_returns_status_and_stop_reason():
    run_id = "run_status_" + uuid.uuid4().hex[:8]
    service.store.create_run(
        run_id, "finance-agent", {"query": "x"}, "local", "ollama", "llama3.1",
    )
    service.store.update_run(run_id, status="failed", error={"code": "RUN_FAILED"})
    response = client.get(f"/runs/{run_id}/status")
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["status"] == "failed"
    assert body["stopReason"]["code"] == "RUN_FAILED"


def test_the_status_route_404s_for_an_unknown_run():
    assert client.get("/runs/does-not-exist/status").status_code == 404
