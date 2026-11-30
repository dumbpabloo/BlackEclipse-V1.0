"""Optional headless host profile (W18).

This is an **opt-in** way to run the SAME runtime on a small always-on Windows
machine: FastAPI + the existing automation scheduler + the channel gateway. It is
not a second runtime and it never weakens the local-first default:

- nothing starts unless `HARNESS_HEADLESS=1` (or `--print-config` is used);
- the default bind is loopback; a remote bind additionally requires
  `HARNESS_HEADLESS_ALLOW_REMOTE=1` AND a configured `HARNESS_AUTH_SECRET` with
  auth not explicitly off — otherwise it refuses with a named error;
- the normal deployment guard still runs at boot and the API surface is the same
  one the desktop app uses (only the process host differs).

Run (Windows):

```
set HARNESS_HEADLESS=1
npm run host:headless
```

or `scripts\\vendor\\python\\python.exe -m harness.host.headless` with `PYTHONPATH`
pointing at `python/`.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import asdict, dataclass
from typing import Any, Optional

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}
DEFAULT_PORT = 8790


class HeadlessHostError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class HeadlessConfig:
    bind: str = "127.0.0.1"
    port: int = DEFAULT_PORT
    allow_remote: bool = False
    auth_configured: bool = False
    auth_off: bool = False

    @property
    def loopback(self) -> bool:
        return self.bind in LOOPBACK_HOSTS

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": "headless",
            "bind": self.bind,
            "port": self.port,
            "loopbackOnly": self.loopback,
            "allowRemote": self.allow_remote,
            "authConfigured": self.auth_configured,
            "authOff": self.auth_off,
            "runtime": "harness.main:app",
            "channels": "gateway",
            "automation": "on",
            "localFirst": self.loopback,
        }


def enabled(env: Optional[dict[str, str]] = None) -> bool:
    source = env if env is not None else os.environ
    return str(source.get("HARNESS_HEADLESS") or "").strip().lower() in ("1", "on", "true", "yes")


def config_from_env(env: Optional[dict[str, str]] = None) -> HeadlessConfig:
    source = env if env is not None else os.environ
    bind = str(source.get("HARNESS_HEADLESS_BIND") or "127.0.0.1").strip()
    try:
        port = int(str(source.get("HARNESS_HEADLESS_PORT") or DEFAULT_PORT))
    except ValueError as exc:
        raise HeadlessHostError("HEADLESS_PORT_INVALID", "HARNESS_HEADLESS_PORT must be a number") from exc
    auth_flag = str(source.get("HARNESS_AUTH") or "").strip().lower()
    return HeadlessConfig(
        bind=bind,
        port=port,
        allow_remote=str(source.get("HARNESS_HEADLESS_ALLOW_REMOTE") or "").strip().lower() in ("1", "on", "true", "yes"),
        auth_configured=bool(str(source.get("HARNESS_AUTH_SECRET") or "").strip()),
        auth_off=auth_flag in ("0", "off", "false", "no"),
    )


def validate(config: HeadlessConfig, *, require_enabled: bool = True) -> dict[str, Any]:
    """Return the effective plan or raise a named refusal. Never guesses."""
    if require_enabled and not enabled():
        raise HeadlessHostError(
            "HEADLESS_NOT_ENABLED",
            "the headless host is opt-in: set HARNESS_HEADLESS=1 (or run with --print-config)",
        )
    if not 1 <= int(config.port) <= 65535:
        raise HeadlessHostError("HEADLESS_PORT_INVALID", f"port {config.port} is out of range")
    if not config.loopback:
        if not config.allow_remote:
            raise HeadlessHostError(
                "HEADLESS_REMOTE_NOT_ALLOWED",
                f"refusing to bind {config.bind!r}: set HARNESS_HEADLESS_ALLOW_REMOTE=1 to opt in",
            )
        if config.auth_off:
            raise HeadlessHostError(
                "HEADLESS_AUTH_REQUIRED",
                "a remote headless bind requires authentication; HARNESS_AUTH=off is refused",
            )
        if not config.auth_configured:
            raise HeadlessHostError(
                "HEADLESS_AUTH_REQUIRED",
                "a remote headless bind requires HARNESS_AUTH_SECRET",
            )
    return config.to_dict()


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Run the opt-in headless Eclipse runtime")
    parser.add_argument("--print-config", action="store_true", help="print the effective plan and exit")
    parser.add_argument("--bind", default=None)
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args(argv)

    config = config_from_env()
    if args.bind:
        config = HeadlessConfig(
            bind=args.bind, port=config.port, allow_remote=config.allow_remote,
            auth_configured=config.auth_configured, auth_off=config.auth_off,
        )
    if args.port:
        config = HeadlessConfig(
            bind=config.bind, port=args.port, allow_remote=config.allow_remote,
            auth_configured=config.auth_configured, auth_off=config.auth_off,
        )
    try:
        plan = validate(config, require_enabled=not args.print_config)
    except HeadlessHostError as exc:
        print(f"{exc.code}: {exc.message}", file=sys.stderr)
        return 2
    if args.print_config:
        print(json.dumps(plan, indent=2, sort_keys=True))
        return 0

    # Reuse the ONE runtime entry: instance lock, deployment guard and uvicorn.
    from ..main import main as run_runtime  # noqa: PLC0415

    print(f"[headless] {plan['bind']}:{plan['port']} (mode={plan['mode']}, localFirst={plan['localFirst']})")
    run_runtime(host=config.bind, port=config.port)
    return 0


if __name__ == "__main__":  # pragma: no cover - process entry
    raise SystemExit(main())


__all__ = [
    "DEFAULT_PORT",
    "HeadlessConfig",
    "HeadlessHostError",
    "config_from_env",
    "enabled",
    "main",
    "validate",
]
