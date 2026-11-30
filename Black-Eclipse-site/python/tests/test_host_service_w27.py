"""W27: the always-on host service plan (pure, no real service is installed)."""

from __future__ import annotations

from pathlib import Path

import pytest

from harness.host import service


def _root(tmp_path: Path) -> Path:
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "headless-host.js").write_text("// host\n", encoding="utf-8")
    return tmp_path


def test_plan_points_at_the_one_host_script_and_a_loopback_bind(tmp_path):
    plan = service.build_plan(app_root=_root(tmp_path), node="node.exe", port=8791)
    assert plan.script.name == "headless-host.js"
    assert plan.command() == f'"node.exe" "{plan.script}"'
    env = plan.environment()
    assert env["HARNESS_HEADLESS"] == "1"
    assert env["HARNESS_HEADLESS_BIND"] == "127.0.0.1"
    assert env["HARNESS_HEADLESS_PORT"] == "8791"
    assert plan.to_dict()["port"] == 8791


def test_a_missing_script_is_refused(tmp_path):
    with pytest.raises(service.ServiceError) as excinfo:
        service.build_plan(app_root=tmp_path)
    assert excinfo.value.code == "SERVICE_SCRIPT_MISSING"


def test_windows_install_is_a_startup_task_with_the_plan_command(tmp_path):
    plan = service.build_plan(app_root=_root(tmp_path))
    args = service.schtasks_create_args(plan)
    assert args[:3] == ["schtasks", "/Create", "/TN"]
    assert "/SC" in args and args[args.index("/SC") + 1] == "ONSTART"
    assert "/RL" in args and args[args.index("/RL") + 1] == "HIGHEST"
    assert args[args.index("/TR") + 1] == plan.command()


def test_install_refuses_a_non_windows_host(tmp_path):
    plan = service.build_plan(app_root=_root(tmp_path))
    with pytest.raises(service.ServiceError) as excinfo:
        service.install(plan, platform_name="Linux")
    assert excinfo.value.code == "SERVICE_PLATFORM_UNSUPPORTED"


def test_systemd_unit_is_hardened_and_uses_the_same_command(tmp_path):
    plan = service.build_plan(app_root=_root(tmp_path), port=8792)
    unit = service.systemd_unit(plan)
    assert "NoNewPrivileges=true" in unit
    assert "ProtectSystem=strict" in unit
    assert "PrivateTmp=true" in unit
    assert "Restart=on-failure" in unit
    assert "HARNESS_HEADLESS_PORT=8792" in unit
    assert "headless-host.js" in unit
    assert "WantedBy=multi-user.target" in unit
