"""Chart HTTP routes accept the front door's transport operator flag.

The native proxy adds `operator: true` to authorized JSON mutations. Chart
routes authenticate via `require_operator` and validate the rest of the body as
a strict ChartSpec, so that transport key must not leak into spec validation.
"""

from __future__ import annotations

import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-charts-api-"), "agent-memory.db"),
)
os.environ.setdefault(
    "HARNESS_ARTIFACT_ROOT",
    os.path.join(tempfile.mkdtemp(prefix="be-charts-files-"), "artifacts"),
)

from fastapi.testclient import TestClient  # noqa: E402

from harness.main import app  # noqa: E402

client = TestClient(app)

_SPEC = {
    "kind": "line",
    "title": "Proxy transport flag",
    "categories": ["a", "b"],
    "series": [{"name": "s", "data": [1, 2]}],
}


def test_render_accepts_operator_transport_flag():
    res = client.post("/charts/render", json={**_SPEC, "operator": True})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "OK"
    assert body["figure"]["title"] == _SPEC["title"]


def test_code_accepts_operator_transport_flag():
    res = client.post("/charts/code", json={**_SPEC, "operator": True})
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "OK"
    assert "spec" in res.json()


def test_unknown_chart_field_is_still_refused():
    res = client.post("/charts/render", json={**_SPEC, "bogus": 1})
    assert res.status_code == 400
    assert "bogus" in str(res.json()["detail"])
