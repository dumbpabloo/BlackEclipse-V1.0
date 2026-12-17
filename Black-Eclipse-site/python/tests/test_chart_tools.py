"""Chart Tool SDK service, store, validation and harness-tool tests."""

from __future__ import annotations

import pytest

from harness.chart_tools.examples import EXAMPLES
from harness.chart_tools.manifest import validate_tool
from harness.chart_tools.service import ChartToolError, ChartToolService
from harness.chart_tools.store import ChartToolStore
from harness.persistence import AgentMemoryStore


@pytest.fixture()
def svc(tmp_path):
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        yield ChartToolService(ChartToolStore(store))
    finally:
        store.close()


def _payload(example=EXAMPLES[0], **overrides):
    payload = {"manifest": dict(example["manifest"]), "source": example["source"]}
    payload.update(overrides)
    return payload


def test_examples_validate() -> None:
    for example in EXAMPLES:
        validated, issues = validate_tool({"manifest": example["manifest"], "source": example["source"]})
        assert issues == [], (example["slug"], issues)
        assert validated["mode"] == "declarative"


def test_declarative_tool_is_contract_tested_and_auto_activated(svc) -> None:
    result = svc.create(_payload())
    tool = result["tool"]
    assert tool["slug"] == "cvd"
    assert tool["status"] == "active"
    assert result["test"]["ok"] is True
    assert [c["name"] for c in result["test"]["checks"]] == [
        "manifest", "display-list", "unavailable-handling",
    ]
    assert svc.get_tool("cvd")["manifest"]["kind"] == "pane"


def test_sandbox_tool_passes_static_safety_but_awaits_activation(svc) -> None:
    manifest = dict(EXAMPLES[0]["manifest"])
    manifest.update({"id": "custom-js", "name": "Custom JS", "version": "1.0.0"})
    manifest["render"] = {"mode": "sandbox"}
    source = {"source": "export function compute(s){ return s; } export function draw(){ return {commands:[]}; }"}
    result = svc.create({"manifest": manifest, "source": source})
    assert result["tool"]["status"] == "tested"
    activated = svc.activate("custom-js")
    assert activated["tool"]["status"] == "active"


def test_sandbox_tool_that_reaches_network_is_refused(svc) -> None:
    manifest = dict(EXAMPLES[0]["manifest"])
    manifest.update({"id": "bad-js", "name": "Bad", "version": "1.0.0"})
    manifest["render"] = {"mode": "sandbox"}
    source = {"source": "export function draw(){ fetch('https://evil.example'); return {commands:[]}; }"}
    with pytest.raises(ChartToolError) as excinfo:
        svc.create({"manifest": manifest, "source": source})
    assert excinfo.value.code == "INVALID_TOOL"
    assert any("fetch" in issue for issue in excinfo.value.issues)


def test_attach_detach_and_snapshot(svc) -> None:
    svc.create(_payload())
    attached = svc.attach({"slug": "cvd", "placement": "pane", "params": {"signalPeriod": 8}})["attachment"]
    assert attached["slug"] == "cvd"
    assert attached["placement"] == "pane"
    assert attached["params"] == {"signalPeriod": 8}
    snap = svc.snapshot()
    assert snap["attachments"][0]["instanceId"] == attached["instanceId"]
    assert len(snap["examples"]) == len(EXAMPLES)
    detached = svc.detach({"instanceId": attached["instanceId"]})
    assert detached["detached"] is True
    assert svc.snapshot()["attachments"] == []


def test_update_creates_version_and_delete_removes_it(svc) -> None:
    svc.create(_payload())
    updated = svc.update("cvd", {"manifest": {**EXAMPLES[0]["manifest"], "version": "1.1.0"}})
    assert updated["tool"]["version"] == "1.1.0"
    assert len(svc.list_versions("cvd")) == 2
    svc.delete("cvd")
    with pytest.raises(ChartToolError):
        svc.get_tool("cvd")


def test_preview_reports_fit_and_missing_capabilities(svc) -> None:
    svc.create(_payload())
    svc.set_state({"symbol": "AAPL", "market": "US", "timeframe": "1D", "capabilities": {"trades": False, "depth": False}})
    preview = svc.preview("cvd")
    assert preview["test"]["ok"] is True
    assert preview["fit"]["missingCapabilities"] == ["trades"]
    assert "UNAVAILABLE" in preview["fit"]["note"]
    svc.set_state({"symbol": "BTCUSDT", "market": "CRYPTO", "timeframe": "1m", "capabilities": {"trades": True, "depth": True}})
    assert svc.preview("cvd")["fit"]["missingCapabilities"] == []


def test_layout_patch_queue_ack_and_validation(svc) -> None:
    svc.layout_update({"symbol": "ethusdt", "timeframe": "5m", "tools": [{"slug": "cvd", "placement": "pane"}]})
    snap = svc.snapshot()
    patch = snap["layoutPatch"]
    assert patch["revision"] == 1
    assert patch["patch"]["symbol"] == "ethusdt"
    assert patch["patch"]["tools"][0]["slug"] == "cvd"
    assert patch["patch"]["tools"][0]["placement"] == "pane"
    assert svc.layout_ack(1)["acknowledged"] is True
    assert svc.snapshot()["layoutPatch"] is None
    assert svc.layout_ack(1)["acknowledged"] is False
    with pytest.raises(ChartToolError):
        svc.layout_update({"unknown": True})


def test_state_roundtrip_keeps_only_compact_fields(svc) -> None:
    saved = svc.set_state({
        "symbol": "BTCUSDT", "market": "CRYPTO", "timeframe": "1m",
        "capabilities": {"trades": True, "depth": True},
        "tools": [{"slug": "cvd", "placement": "pane"}],
        "extra": "dropped",
    })
    assert saved["state"]["symbol"] == "BTCUSDT"
    state = svc.get_state()["state"]
    assert "extra" not in state
    assert state["tools"] == [{"slug": "cvd", "placement": "pane"}]
