"""ACP (Agent Client Protocol) client adapter for hosting external agent CLIs.

Allows Black Eclipse's harness to supervise external coding-agent runtimes
(Claude Code, Codex CLI, Gemini CLI, OpenCode, or any stdio JSON-RPC 2.0 ACP
binary) inside an isolated agent workspace with bounded timeouts and clean
shutdown/idle-unload.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import shutil
from typing import Any, Optional


@dataclass(frozen=True)
class ExternalRuntimeSpec:
    id: str
    command: str
    args: tuple[str, ...] = ()
    protocol: str = "acp-stdio"
    env_allowlist: tuple[str, ...] = (
        "PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "COMSPEC",
        "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
    )


BUILTIN_EXTERNAL_RUNTIMES: dict[str, ExternalRuntimeSpec] = {
    "claude-code": ExternalRuntimeSpec(id="claude-code", command="claude", args=("--acp",)),
    "codex": ExternalRuntimeSpec(id="codex", command="codex", args=("--acp",)),
    "gemini-cli": ExternalRuntimeSpec(id="gemini-cli", command="gemini", args=("--acp",)),
    "opencode": ExternalRuntimeSpec(id="opencode", command="opencode", args=("acp",)),
}


def detect_available_runtimes(
    specs: Optional[dict[str, ExternalRuntimeSpec]] = None,
) -> list[dict[str, Any]]:
    """Report which configured external CLI runtimes are installed on PATH."""
    catalog = specs or BUILTIN_EXTERNAL_RUNTIMES
    out: list[dict[str, Any]] = []
    for spec in catalog.values():
        resolved = shutil.which(spec.command)
        out.append({
            "id": spec.id,
            "command": spec.command,
            "args": list(spec.args),
            "protocol": spec.protocol,
            "available": resolved is not None,
            "resolvedPath": resolved,
        })
    return out


class ACPClientSession:
    """Manages one stdio JSON-RPC 2.0 ACP subprocess bound to a workspace."""

    def __init__(self, spec: ExternalRuntimeSpec, workspace: str | Path) -> None:
        self.spec = spec
        self.workspace = Path(workspace).resolve()
        self._proc: Optional[asyncio.subprocess.Process] = None
        self._req_id = 0
        self._lock = asyncio.Lock()

    @property
    def is_running(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    def _filtered_env(self) -> dict[str, str]:
        return {k: v for k, v in os.environ.items() if k in self.spec.env_allowlist}

    async def start(self) -> None:
        if self.is_running:
            return
        self.workspace.mkdir(parents=True, exist_ok=True)
        self._proc = await asyncio.create_subprocess_exec(
            self.spec.command,
            *self.spec.args,
            cwd=str(self.workspace),
            env=self._filtered_env(),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

    async def request(self, method: str, params: Optional[dict[str, Any]] = None, *, timeout_s: float = 30.0) -> dict[str, Any]:
        """Send one JSON-RPC 2.0 request and wait for its matching response."""
        async with self._lock:
            if not self.is_running:
                await self.start()
            assert self._proc is not None and self._proc.stdin is not None and self._proc.stdout is not None
            self._req_id += 1
            rid = self._req_id
            payload = {"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}
            line = (json.dumps(payload) + "\n").encode("utf-8")
            self._proc.stdin.write(line)
            await self._proc.stdin.drain()

            async def _read_response() -> dict[str, Any]:
                assert self._proc is not None and self._proc.stdout is not None
                while True:
                    raw = await self._proc.stdout.readline()
                    if not raw:
                        raise RuntimeError(f"ACP runtime '{self.spec.id}' closed stdout unexpectedly")
                    msg = json.loads(raw.decode("utf-8"))
                    if msg.get("id") == rid:
                        if "error" in msg:
                            raise RuntimeError(f"ACP error: {msg['error']}")
                        return msg.get("result", {})

            return await asyncio.wait_for(_read_response(), timeout=timeout_s)

    async def stop(self) -> None:
        if self._proc is None:
            return
        if self._proc.stdin is not None:
            try:
                self._proc.stdin.close()
            except Exception:  # noqa: BLE001
                pass
        if self._proc.returncode is None:
            self._proc.kill()
            try:
                await asyncio.wait_for(self._proc.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                pass
        self._proc = None


__all__ = [
    "ACPClientSession",
    "BUILTIN_EXTERNAL_RUNTIMES",
    "ExternalRuntimeSpec",
    "detect_available_runtimes",
]
