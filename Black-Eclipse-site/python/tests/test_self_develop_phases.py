"""Tests for Eclipse self-development Phases 1-3:
- Phase 1: selfhost LandingPlan previewChannelAvailable + Creator Mode dynamic tools
- Phase 2: UISlotService workbench.panel / chat.block + dispatch_action
- Phase 3: AgentLoopService reversible registration and lookup
"""

from __future__ import annotations

from pathlib import Path

import pytest

from harness.code.selfhost import plan_landing
from harness.dynamic.service import DynamicError, DynamicPackages
from harness.dynamic.tools import build_dynamic_tools
from harness.kernel.services.agent_loop import AgentLoopService
from harness.kernel.services.ui import SLOTS, UISlotService, slot_for_ui_kind


def test_phase1_plan_landing_marks_preview_channel_for_frontend() -> None:
    plan = plan_landing(["src/components/chat/promote-change.tsx"])
    assert plan.buildRequired is True
    assert plan.previewChannelAvailable is True
    assert plan.to_dict()["previewChannelAvailable"] is True


def test_phase1_plan_landing_no_preview_for_authority_refusal() -> None:
    plan = plan_landing(["python/harness/code/policy.py"])
    assert plan.maintenanceRequired is True
    assert plan.previewChannelAvailable is False


@pytest.mark.asyncio
async def test_phase1_dynamic_tools_require_approval_to_run(tmp_path: Path) -> None:
    pkgs = DynamicPackages(root=tmp_path)
    tools = build_dynamic_tools(pkgs, default_session_id="s1")

    defined = tools["dynamic_define"]("demo_tool", "def handle(x): return x")
    assert defined["pluginId"] == "demo_tool"
    assert len(tools["dynamic_list"]()) == 1

    with pytest.raises(DynamicError) as exc:
        await tools["dynamic_run"]("demo_tool", approved=False)
    assert exc.value.code == "DYNAMIC_APPROVAL_REQUIRED"


def test_phase2_ui_slots_support_workbench_and_actions() -> None:
    assert "workbench.panel" in SLOTS
    assert "chat.block" in SLOTS
    assert slot_for_ui_kind("workbench_panel") == "workbench.panel"
    assert slot_for_ui_kind("chat_block") == "chat.block"

    svc = UISlotService()
    dispose = svc.register(
        "workbench.panel",
        "risk-check",
        lambda: {"type": "status", "status": "OK"},
        title="Risk Check",
        plugin_id="my-plugin",
        action_handler=lambda action, payload, _ctx: {"ok": True, "action": action, "payload": payload},
    )
    assert svc.render("workbench.panel", "risk-check") == {"type": "status", "status": "OK"}
    res = svc.dispatch_action("workbench.panel", "risk-check", "refresh", {"force": True})
    assert res == {"ok": True, "action": "refresh", "payload": {"force": True}}
    dispose()
    assert svc.entries("workbench.panel") == []


def test_phase3_agent_loop_service_register_replace_and_dispose() -> None:
    svc = AgentLoopService()
    default_runner = lambda *a, **kw: "default"
    custom_runner = lambda *a, **kw: "custom"

    svc.register("default", default_runner, description="Built-in graph loop")
    assert svc.get().runner is default_runner

    dispose_custom = svc.register("coding_tdd", custom_runner, plugin_id="tdd-plugin")
    assert svc.names() == ["coding_tdd", "default"]
    assert svc.get("coding_tdd").runner is custom_runner

    dispose_custom()
    assert svc.names() == ["default"]
    with pytest.raises(KeyError):
        svc.get("coding_tdd")
