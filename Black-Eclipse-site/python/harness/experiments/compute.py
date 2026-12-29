"""Compute backend contract (local first) for experiment runs.

The contract is intentionally small and additive: stage an immutable snapshot,
quote, execute, receipt. The local backend runs through the existing isolated
`code.sandbox`; remote adapters (SSH/Slurm/...) can implement the same shape
later without adding a second queue (Fabric jobs remain the queue).
"""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import io
import os
import tarfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional


class ComputeError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@dataclass(frozen=True)
class SnapshotRef:
    snapshotId: str
    sha256: str
    path: str
    bytes: int
    source: str
    sourceCommit: Optional[str] = None
    files: int = 0


@dataclass(frozen=True)
class ComputeQuote:
    backend: str
    currency: str = "USD"
    estimatedUsd: Optional[float] = None
    pricingSource: str = "unavailable"  # quote | provider_billing | local_free | unavailable
    exact: bool = False
    detail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "backend": self.backend, "currency": self.currency,
            "estimatedUsd": self.estimatedUsd, "pricingSource": self.pricingSource,
            "exact": self.exact, "detail": self.detail,
        }


@dataclass
class ComputeReceipt:
    status: str = "failed"  # succeeded | failed | cancelled | timed_out
    exitCode: Optional[int] = None
    stdout: str = ""
    stderr: str = ""
    timedOut: bool = False
    cancelled: bool = False
    durationMs: int = 0
    backend: str = "local"
    detail: dict[str, Any] = field(default_factory=dict)


def stage_snapshot_files(
    root: str | Path,
    relative_paths: list[str],
    *,
    snapshot_dir: Optional[str | Path] = None,
    source_commit: Optional[str] = None,
) -> SnapshotRef:
    """Create a deterministic gzipped tar of explicit files (immutable, hashed)."""
    base = Path(root).resolve()
    if not base.is_dir():
        raise ComputeError("SNAPSHOT_ROOT_INVALID", f"workspace root does not exist: {base}")
    rels = sorted({str(p).replace("\\", "/").strip("/") for p in relative_paths if str(p).strip()})
    if not rels:
        raise ComputeError("SNAPSHOT_EMPTY", "no files supplied for snapshot")
    buf = io.BytesIO()
    # gzip embeds a wall-clock mtime in its header; fix it to 0 so identical
    # file sets hash identically across calls and restarts.
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
      with tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as tar:
          for rel in rels:
              path = (base / rel).resolve()
              try:
                  path.relative_to(base)
              except ValueError as exc:
                  raise ComputeError("SNAPSHOT_PATH_OUTSIDE_ROOT", f"{rel!r} is outside root") from exc
              if not path.is_file():
                  raise ComputeError("SNAPSHOT_FILE_MISSING", f"{rel!r} does not exist")
              data = path.read_bytes()
              info = tarfile.TarInfo(name=rel)
              info.size = len(data)
              info.mode = 0o644
              info.mtime = 0
              info.uid = info.gid = 0
              info.uname = info.gname = ""
              tar.addfile(info, io.BytesIO(data))
    raw = buf.getvalue()
    sha = hashlib.sha256(raw).hexdigest()
    snap_dir = Path(snapshot_dir or os.environ.get("HARNESS_EXPERIMENT_SNAPSHOT_DIR") or (base / ".black-eclipse" / "experiment-snapshots"))
    snap_dir.mkdir(parents=True, exist_ok=True)
    target = snap_dir / f"{sha[:32]}.tar.gz"
    if not target.exists():
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.replace(target)
    return SnapshotRef(
        snapshotId=f"snap_{sha[:24]}", sha256=sha, path=str(target), bytes=len(raw),
        source="files", sourceCommit=source_commit, files=len(rels),
    )


def stage_snapshot_git(root: str | Path, *, commit: Optional[str] = None, snapshot_dir: Optional[str | Path] = None) -> SnapshotRef:
    """Archive a Git commit with `git archive` into the content-addressed store."""
    import subprocess

    base = Path(root).resolve()
    ref = commit or "HEAD"
    try:
        done = subprocess.run(
            ["git", "-C", str(base), "archive", "--format=tar.gz", ref],
            capture_output=True, timeout=60,
        )
    except Exception as exc:  # noqa: BLE001
        raise ComputeError("SNAPSHOT_FAILED", f"git archive failed: {exc}") from exc
    if done.returncode != 0 or not done.stdout:
        raise ComputeError("SNAPSHOT_FAILED", (done.stderr or b"git archive failed").decode("utf-8", "replace")[:300])
    raw = done.stdout
    sha = hashlib.sha256(raw).hexdigest()
    snap_dir = Path(snapshot_dir or os.environ.get("HARNESS_EXPERIMENT_SNAPSHOT_DIR") or (base / ".black-eclipse" / "experiment-snapshots"))
    snap_dir.mkdir(parents=True, exist_ok=True)
    target = snap_dir / f"{sha[:32]}.tar.gz"
    if not target.exists():
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(raw)
        tmp.replace(target)
    return SnapshotRef(
        snapshotId=f"snap_{sha[:24]}", sha256=sha, path=str(target), bytes=len(raw),
        source="git", sourceCommit=ref,
    )


class ComputeBackend:
    name = "base"

    def quote(self, *, command: list[str], timeout_s: int = 300) -> ComputeQuote:
        return ComputeQuote(self.name)

    def stage_snapshot(self, root: str | Path, *, commit: Optional[str] = None,
                       files: Optional[list[str]] = None, snapshot_dir: Optional[str | Path] = None) -> SnapshotRef:
        if files:
            return stage_snapshot_files(root, files, snapshot_dir=snapshot_dir, source_commit=commit)
        return stage_snapshot_git(root, commit=commit, snapshot_dir=snapshot_dir)

    async def execute(
        self, *, run_id: str, experiment_id: str, command: list[str], cwd: str,
        timeout_s: int = 300, snapshot: Optional[SnapshotRef] = None,
    ) -> ComputeReceipt:
        raise NotImplementedError

    def cancel(self, run_id: str) -> dict[str, Any]:
        return {"verified": False, "status": "not_supported"}


class LocalBackend(ComputeBackend):
    """Local execution through the existing isolated `code.sandbox`."""

    name = "local"

    def quote(self, *, command: list[str], timeout_s: int = 300) -> ComputeQuote:
        return ComputeQuote(
            backend=self.name, estimatedUsd=0.0, pricingSource="local_free",
            exact=True, detail="local process; no provider billing",
        )

    async def execute(
        self, *, run_id: str, experiment_id: str, command: list[str], cwd: str,
        timeout_s: int = 300, snapshot: Optional[SnapshotRef] = None,
    ) -> ComputeReceipt:
        if not command or not isinstance(command, list):
            raise ComputeError("COMMAND_REQUIRED", "an argv list is required")
        workdir = Path(cwd or ".").resolve()
        if not workdir.is_dir():
            raise ComputeError("WORKDIR_INVALID", f"cwd does not exist: {workdir}")
        try:
            from ..code import sandbox
            from ..code.sandbox import RunSpec
        except Exception as exc:  # noqa: BLE001
            return ComputeReceipt(status="failed", backend=self.name, detail={"error": f"sandbox unavailable: {exc}"})
        spec = RunSpec(
            argv=[str(a) for a in command],
            cwd=workdir,
            env=sandbox.build_env(),
            timeout_s=max(1, int(timeout_s)),
            output_cap_bytes=200_000,
            network=False,
        )
        import threading
        cancel = threading.Event()
        try:
            raw = await asyncio.get_running_loop().run_in_executor(
                None, lambda: sandbox.run(spec, cancel_event=cancel),
            )
        except Exception as exc:  # noqa: BLE001 - refusal is an honest failed receipt
            return ComputeReceipt(
                status="failed", backend=self.name, detail={"error": f"{type(exc).__name__}: {exc}"},
            )
        if raw.cancelled:
            status = "cancelled"
        elif raw.timed_out:
            status = "timed_out"
        elif raw.exit_code == 0:
            status = "succeeded"
        else:
            status = "failed"
        return ComputeReceipt(
            status=status, exitCode=raw.exit_code, stdout=(raw.output or "")[:100_000],
            stderr="", timedOut=bool(raw.timed_out), cancelled=bool(raw.cancelled),
            durationMs=int(getattr(raw, "duration_ms", 0) or 0), backend=getattr(raw, "backend", self.name),
            detail={"truncated": bool(getattr(raw, "truncated", False))},
        )


BACKENDS: dict[str, ComputeBackend] = {"local": LocalBackend()}


def get_backend(name: str = "local") -> ComputeBackend:
    backend = BACKENDS.get(str(name or "local"))
    if backend is None:
        raise ComputeError("BACKEND_UNAVAILABLE", f"compute backend {name!r} is not installed")
    return backend


__all__ = [
    "BACKENDS", "ComputeBackend", "ComputeError", "ComputeQuote", "ComputeReceipt",
    "LocalBackend", "SnapshotRef", "get_backend", "stage_snapshot_files", "stage_snapshot_git",
]
