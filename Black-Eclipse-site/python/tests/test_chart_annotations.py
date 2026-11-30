"""W22: persistent chart annotations with a source-or-opinion rule."""

from __future__ import annotations

import asyncio
import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-annotations-"), "agent-memory.db"),
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from harness.charts.annotations import (  # noqa: E402
    AnnotationError,
    AnnotationStore,
    normalize_annotation,
)
from harness.charts.tools import chart_annotate, register_chart_tools  # noqa: E402
from harness.main import app  # noqa: E402
from harness.persistence import AgentMemoryStore  # noqa: E402
from harness.tools import ToolContext, ToolRegistry  # noqa: E402

client = TestClient(app)


@pytest.fixture()
def store(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "am.db"))
    yield AnnotationStore(memory)
    memory.close()


def test_lines_zones_and_markers_persist_per_symbol(store):
    line = store.add("aapl", "1D", "line", {"price": 200}, source="10-K")
    zone = store.add("AAPL", "1D", "zone", {"low": 180, "high": 190}, is_opinion=True)
    marker = store.add("AAPL", "1D", "marker", {"price": 195, "time": "2026-11-20"}, source="news")
    again = AnnotationStore(store._store)  # a NEW store over the same DB sees them
    records = again.list("AAPL", "1D")
    assert [record["id"] for record in records] == [line["id"], zone["id"], marker["id"]]
    assert records[0]["symbol"] == "AAPL" and records[1]["kind"] == "zone"
    assert records[1]["isOpinion"] is True
    assert records[2]["payload"]["time"] == "2026-11-20"


def test_a_wildcard_annotation_applies_to_every_timeframe(store):
    store.add("MSFT", "*", "line", {"price": 420}, source="company filing")
    store.add("MSFT", "1W", "line", {"price": 430}, is_opinion=True)
    assert len(store.list("MSFT", "1D")) == 1
    assert len(store.list("MSFT", "1W")) == 2
    assert store.list("MSFT") and len(store.list("MSFT")) == 2


def test_provenance_is_required_and_validated():
    with pytest.raises(AnnotationError) as caught:
        normalize_annotation("AAPL", "1D", "line", {"price": 200})
    assert caught.value.code == "ANNOTATION_SOURCE_REQUIRED"

    with pytest.raises(AnnotationError) as caught:
        normalize_annotation("AAPL", "1D", "zone", {"low": 200, "high": 200}, source="x")
    assert caught.value.code == "ANNOTATION_PAYLOAD_INVALID"

    for args in (
        ("bad symbol!", "1D", "line", {"price": 1}),
        ("AAPL", "7D", "line", {"price": 1}),
        ("AAPL", "1D", "arc", {"price": 1}),
        ("AAPL", "1D", "marker", {"price": 1}),
        ("AAPL", "1D", "line", {}),
    ):
        with pytest.raises(AnnotationError):
            normalize_annotation(*args, source="x")


def test_remove_is_idempotent_and_reports_misses(store):
    record = store.add("NVDA", "1h", "line", {"price": 150}, source="x")
    assert store.remove(record["id"]) is True
    assert store.remove(record["id"]) is False
    assert store.list("NVDA") == []


def test_the_agent_tool_adds_lists_and_removes(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "tool.db"))
    try:
        ctx = ToolContext(run_id="run_ann", log=lambda *_: None, memory_store=memory)
        text, payload = asyncio.run(chart_annotate({
            "action": "add", "symbol": "AAPL", "timeframe": "1D", "kind": "line",
            "payload": {"price": 210}, "source": "Q3 filing",
        }, ctx))
        assert payload["status"] == "OK"
        annotation_id = payload["annotation"]["id"]
        assert "AAPL" in text

        text, payload = asyncio.run(chart_annotate({
            "action": "list", "symbol": "AAPL", "timeframe": "1D",
        }, ctx))
        assert [item["id"] for item in payload["annotations"]] == [annotation_id]

        text, payload = asyncio.run(chart_annotate({"action": "remove", "id": annotation_id}, ctx))
        assert payload["removed"] is True
    finally:
        memory.close()


def test_the_tool_is_registered_as_a_write():
    registry = ToolRegistry()
    assert register_chart_tools(registry) == ["python_chart", "chart_annotate"]
    tool = registry.get("chart_annotate")
    assert tool is not None and tool.permission == "write" and tool.effect == "write"


def test_the_http_routes_list_add_and_remove():
    created = client.post("/charts/annotations", json={
        "symbol": "TSLA", "timeframe": "1D", "kind": "zone",
        "payload": {"low": 200, "high": 220}, "isOpinion": True,
    })
    assert created.status_code == 200, created.text
    annotation_id = created.json()["annotation"]["id"]

    listed = client.get("/charts/annotations", params={"symbol": "TSLA", "timeframe": "1D"})
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()["annotations"]] == [annotation_id]

    refused = client.post("/charts/annotations", json={
        "symbol": "TSLA", "timeframe": "1D", "kind": "line", "payload": {"price": 1},
    })
    assert refused.status_code == 422
    assert refused.json()["detail"]["code"] == "ANNOTATION_SOURCE_REQUIRED"

    removed = client.delete(f"/charts/annotations/{annotation_id}")
    assert removed.status_code == 200
    again = client.delete(f"/charts/annotations/{annotation_id}")
    assert again.status_code == 404


def test_comments_attach_to_one_annotation_and_require_provenance(store):
    annotation = store.add("AAPL", "1D", "line", {"price": 210}, source="10-K")
    comment = store.add_comment(annotation["id"], "Watch the Q4 guide here.", source="earnings call")
    assert comment["annotationId"] == annotation["id"] and comment["source"] == "earnings call"
    assert store.comments(annotation["id"])[0]["body"].startswith("Watch")

    # The list carries the count so the chart can show it.
    assert store.list("AAPL", "1D")[0]["commentCount"] == 1

    with pytest.raises(AnnotationError) as caught:
        store.add_comment(annotation["id"], "no source")
    assert caught.value.code == "ANNOTATION_SOURCE_REQUIRED"
    with pytest.raises(AnnotationError) as caught:
        store.add_comment(annotation["id"], "  ", is_opinion=True)
    assert caught.value.code == "ANNOTATION_COMMENT_EMPTY"
    with pytest.raises(AnnotationError) as caught:
        store.add_comment(annotation["id"], "x" * 1_001, is_opinion=True)
    assert caught.value.code == "ANNOTATION_COMMENT_TOO_LONG"
    with pytest.raises(AnnotationError) as caught:
        store.add_comment("ann_missing", "x", is_opinion=True)
    assert caught.value.code == "ANNOTATION_NOT_FOUND"


def test_the_tool_adds_and_lists_annotation_comments(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "comments.db"))
    try:
        ctx = ToolContext(run_id="run_ann_c", log=lambda *_: None, memory_store=memory)
        _text, payload = asyncio.run(chart_annotate({
            "action": "add", "symbol": "NVDA", "timeframe": "1D", "kind": "line",
            "payload": {"price": 150}, "isOpinion": True,
        }, ctx))
        annotation_id = payload["annotation"]["id"]
        text, comment = asyncio.run(chart_annotate({
            "action": "comment", "id": annotation_id, "body": "Watching this level.",
            "isOpinion": True,
        }, ctx))
        assert comment["status"] == "OK" and "comment" in text
        _text, listed = asyncio.run(chart_annotate({
            "action": "comments", "id": annotation_id,
        }, ctx))
        assert [row["id"] for row in listed["comments"]] == [comment["comment"]["id"]]
    finally:
        memory.close()


def test_the_http_comment_routes():
    created = client.post("/charts/annotations", json={
        "symbol": "AMD", "timeframe": "1D", "kind": "line",
        "payload": {"price": 180}, "source": "filing",
    })
    annotation_id = created.json()["annotation"]["id"]

    added = client.post(f"/charts/annotations/{annotation_id}/comments", json={
        "body": "This level came from the 10-K.", "source": "10-K",
    })
    assert added.status_code == 200, added.text
    assert added.json()["comment"]["annotationId"] == annotation_id

    listed = client.get(f"/charts/annotations/{annotation_id}/comments")
    assert listed.status_code == 200
    assert len(listed.json()["comments"]) == 1

    refused = client.post(f"/charts/annotations/{annotation_id}/comments", json={"body": "no source"})
    assert refused.status_code == 422

    missing = client.post("/charts/annotations/ann_missing/comments", json={
        "body": "x", "isOpinion": True,
    })
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "ANNOTATION_NOT_FOUND"
