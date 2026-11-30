"""Install the always-on host as a service (W27, self-hosted only).

Scope: ONE user's runtime on a machine they own. This is not a public web app
and it does not add a second runtime - it schedules `scripts/headless-host.js`,
which already refuses a remote bind without `HARNESS_AUTH_SECRET`.

Windows uses Task Scheduler (`schtasks`), because the app ships without a native
service binary. Linux gets a hardened systemd unit that is PRINTED, not
installed, so this module never assumes root or an init system.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import shlex
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

TASK_NAME = "EclipseHost"
DEFAULT_PORT = 8790


class ServiceError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ServicePlan:
    app_root: Path
    node: str = "node"
    port: int = DEFAULT_PORT

    @property
    def script(self) -> Path:
        return self.app_root / "scripts" / "headless-host.js"

    def command(self) -> str:
        return f'"{self.node}" "{self.script}"'

    def environment(self) -> dict[str, str]:
        return {
            "HARNESS_HEADLESS": "1",
            "HARNESS_HEADLESS_BIND": "127.0.0.1",
            "HARNESS_HEADLESS_PORT": str(self.port),
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "taskName": TASK_NAME,
            "appRoot": str(self.app_root),
            "script": str(self.script),
            "command": self.command(),
            "environment": self.environment(),
            "bind": "127.0.0.1",
            "port": self.port,
        }


def default_app_root() -> Path:
    # python/harness/host/service.py -> Black-Eclipse-site
    return Path(__file__).resolve().parents[3]


def build_plan(
    *, app_root: Optional[str | Path] = None, node: Optional[str] = None,
    port: Optional[int] = None,
) -> ServicePlan:
    root = Path(app_root or os.environ.get("BLACK_ECLIPSE_ROOT") or default_app_root())
    if not (root / "scripts" / "headless-host.js").is_file():
        raise ServiceError("SERVICE_SCRIPT_MISSING", f"{root} does not contain scripts/headless-host.js")
    return ServicePlan(
        app_root=root,
        node=node or os.environ.get("BLACK_ECLIPSE_NODE") or "node",
        port=int(port or os.environ.get("HARNESS_HEADLESS_PORT") or DEFAULT_PORT),
    )


def schtasks_create_args(plan: ServicePlan) -> list[str]:
    return [
        "schtasks", "/Create", "/TN", TASK_NAME, "/SC", "ONSTART",
        "/RL", "HIGHEST", "/F", "/TR", plan.command(),
    ]


def schtasks_delete_args() -> list[str]:
    return ["schtasks", "/Delete", "/TN", TASK_NAME, "/F"]


def schtasks_query_args() -> list[str]:
    return ["schtasks", "/Query", "/TN", TASK_NAME]


def systemd_unit(plan: ServicePlan) -> str:
    env = "\n".join(f"Environment={key}={value}" for key, value in plan.environment().items())
    return f"""[Unit]
Description=Eclipse always-on host
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory={plan.app_root}
{env}
ExecStart={shlex.quote(plan.node)} {shlex.quote(str(plan.script))}
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
StateDirectory=eclipse-host
ReadWritePaths={plan.app_root}

[Install]
WantedBy=multi-user.target
"""


def install(plan: ServicePlan, *, platform_name: Optional[str] = None) -> dict[str, Any]:
    name = (platform_name or platform.system()).lower()
    if name != "windows":
        raise ServiceError(
            "SERVICE_PLATFORM_UNSUPPORTED",
            "service install is Windows-only; use --print-systemd on Linux instead",
        )
    completed = subprocess.run(  # noqa: S603 - fixed argument list
        schtasks_create_args(plan), capture_output=True, text=True, check=False,
    )
    if completed.returncode != 0:
        raise ServiceError(
            "SERVICE_INSTALL_FAILED",
            (completed.stderr or completed.stdout or "schtasks failed").strip(),
        )
    return {**plan.to_dict(), "installed": True}


def uninstall(*, platform_name: Optional[str] = None) -> dict[str, Any]:
    name = (platform_name or platform.system()).lower()
    if name != "windows":
        raise ServiceError("SERVICE_PLATFORM_UNSUPPORTED", "uninstall is Windows-only")
    completed = subprocess.run(  # noqa: S603
        schtasks_delete_args(), capture_output=True, text=True, check=False,
    )
    if completed.returncode != 0:
        raise ServiceError(
            "SERVICE_UNINSTALL_FAILED",
            (completed.stderr or completed.stdout or "schtasks failed").strip(),
        )
    return {"taskName": TASK_NAME, "installed": False}


def status(*, platform_name: Optional[str] = None) -> dict[str, Any]:
    name = (platform_name or platform.system()).lower()
    if name != "windows":
        return {"taskName": TASK_NAME, "platform": name, "supported": False}
    completed = subprocess.run(  # noqa: S603
        schtasks_query_args(), capture_output=True, text=True, check=False,
    )
    return {
        "taskName": TASK_NAME,
        "platform": name,
        "installed": completed.returncode == 0,
        "detail": (completed.stdout or completed.stderr or "").strip()[:2000],
    }


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="harness.host.service", description=__doc__)
    parser.add_argument("--print", action="store_true", help="print the effective plan and exit")
    parser.add_argument("--print-systemd", action="store_true", help="print a hardened unit file")
    parser.add_argument("--install", action="store_true")
    parser.add_argument("--uninstall", action="store_true")
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args(argv)
    try:
        if args.print_systemd:
            sys.stdout.write(systemd_unit(build_plan(port=args.port)))
            return 0
        if args.uninstall:
            print(json.dumps(uninstall(), indent=2))
            return 0
        if args.status:
            print(json.dumps(status(), indent=2))
            return 0
        plan = build_plan(port=args.port)
        if args.print:
            print(json.dumps(plan.to_dict(), indent=2))
            return 0
        if args.install:
            print(json.dumps(install(plan), indent=2))
            return 0
        print(json.dumps(plan.to_dict(), indent=2))
    except ServiceError as exc:
        print(f"{exc.code}: {exc.message}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI
    raise SystemExit(main())
