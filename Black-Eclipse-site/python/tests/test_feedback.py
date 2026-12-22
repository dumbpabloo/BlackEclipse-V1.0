"""Explicit message feedback: durable store + evolution routes."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from harness.feedback import FeedbackStore
from harness.persistence import AgentMemoryStore


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def test_record_upsert_and_clear(store):
    fb = FeedbackStore(store)
    up = fb.record(
        message_id="m1",
        rating="up",
        chat_id="c1",
        run_id="run_1",
        agent_id="eclipse-agent",
        prompt="why?",
        response="because",
    )
    assert up is not None and up["rating"] == "up"
    assert fb.get("m1")["runId"] == "run_1"

    # A changed mind updates the same row; the original createdAt survives.
    down = fb.record(message_id="m1", rating="down", reason="wrong data", comment="stale")
    assert down["rating"] == "down"
    assert down["reason"] == "wrong data"
    assert down["createdAt"] == up["createdAt"]
    assert len(fb.list()) == 1

    # Clearing removes the row.
    assert fb.record(message_id="m1", rating=None) is None
    assert fb.get("m1") is None
    assert fb.list() == []


def test_store_bounds_and_validates(store):
    fb = FeedbackStore(store)
    with pytest.raises(ValueError):
        fb.record(message_id="", rating="up")
    with pytest.raises(ValueError):
        fb.record(message_id="m1", rating="meh")
    rec = fb.record(
        message_id="m" * 500,
        rating="down",
        reason="r" * 500,
        comment="c" * 5000,
        response="x" * 9000,
        run_id="run_2",
    )
    assert rec is not None
    assert len(rec["messageId"]) == 200
    assert len(rec["reason"]) == 80
    assert len(rec["comment"]) == 1000
    assert len(rec["responseExcerpt"]) == 4000


def test_summary_counts_and_reasons(store):
    fb = FeedbackStore(store)
    fb.record(message_id="m1", rating="up", run_id="r1")
    fb.record(message_id="m2", rating="down", reason="stale source", run_id="r1")
    fb.record(message_id="m3", rating="down", reason="stale source", run_id="r2")
    fb.record(message_id="m4", rating="down", reason="missed risk", run_id="r3")
    summary = fb.summary()
    assert summary["total"] == 4
    assert summary["up"] == 1 and summary["down"] == 3
    assert summary["byReason"] == {"stale source": 2, "missed risk": 1}
    assert len(summary["recentDown"]) == 3
    assert summary["negativeRate"] == pytest.approx(0.75)
    # No synthetic content in the summary rows.
    assert all("responseExcerpt" not in row for row in summary["recentDown"])


def test_routes_record_list_and_summary(store, monkeypatch):
    from harness.routers import prompt_lab

    monkeypatch.setattr(prompt_lab, "service", type("S", (), {"store": store})())
    app = FastAPI()
    app.include_router(prompt_lab.router)
    client = TestClient(app)

    res = client.post(
        "/evolution/feedback",
        json={
            "messageId": "m1",
            "rating": "down",
            "runId": "run_9",
            "reason": "wrong tool",
            "comment": "used search instead of the quote tool",
            "prompt": "quote AAPL",
            "response": "answer",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["feedback"]["rating"] == "down"
    assert body["feedback"]["runId"] == "run_9"

    listed = client.get("/evolution/feedback?rating=down&runId=run_9").json()["feedback"]
    assert [row["messageId"] for row in listed] == ["m1"]
    summary = client.get("/evolution/feedback/summary").json()["summary"]
    assert summary["down"] == 1 and summary["byReason"] == {"wrong tool": 1}

    bad = client.post("/evolution/feedback", json={"messageId": "m1", "rating": "meh"})
    assert bad.status_code == 422

    cleared = client.post("/evolution/feedback", json={"messageId": "m1", "rating": None})
    assert cleared.status_code == 200 and cleared.json()["feedback"] is None
    assert client.get("/evolution/feedback").json()["feedback"] == []
