"""Idle-timed heavy-work worker pool.

Heavy optional libraries (matplotlib, numpy, plotly, future quant/ML/document
workloads) are kept out of the main agent interpreter: a small persistent child
process is spawned for a worker group on first use, handles jobs over a
length-prefixed pickle protocol, and is terminated after an idle timeout so the
memory returns to the OS. Set ``HARNESS_HEAVY_WORKER=0`` to run inline;
``HARNESS_HEAVY_WORKER_IDLE_S`` controls the idle timeout (default 180 s).
"""

from __future__ import annotations

import asyncio
import atexit
import os
import pickle
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

_IDLE_S = max(10.0, float(os.environ.get("HARNESS_HEAVY_WORKER_IDLE_S", "180") or 180))
_DISABLED = os.environ.get("HARNESS_HEAVY_WORKER", "1").strip().lower() in ("0", "false", "off", "no")


class WorkerJobError(RuntimeError):
    """A job failed inside the worker; preserves the remote error class/code."""

    def __init__(self, message: str, *, error_type: str = "", code: str | None = None,
                 reason: str | None = None) -> None:
        super().__init__(message)
        self.error_type = error_type
        self.code = code
        self.reason = reason


def worker_enabled() -> bool:
    return not _DISABLED


class _Worker:
    def __init__(self, group: str) -> None:
        self.group = group
        self.proc: subprocess.Popen[bytes] | None = None
        self.last_used = 0.0
        self.lock = threading.Lock()

    def _start(self) -> subprocess.Popen[bytes]:
        if self.proc is not None and self.proc.poll() is None:
            return self.proc
        python_dir = str(Path(__file__).resolve().parents[1])
        env = os.environ.copy()
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = python_dir + (os.pathsep + existing if existing else "")
        env.setdefault("MPLBACKEND", "Agg")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [sys.executable, "-m", "harness.heavy_worker", self.group],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=env, creationflags=creationflags,
        )
        self.proc = proc
        return proc

    def call(self, job: str, payload: Any) -> Any:
        with self.lock:
            proc = self._start()
            assert proc.stdin is not None and proc.stdout is not None
            data = pickle.dumps((job, payload), protocol=pickle.HIGHEST_PROTOCOL)
            try:
                proc.stdin.write(struct.pack(">Q", len(data)) + data)
                proc.stdin.flush()
                header = _read_exact(proc.stdout, 8)
                (size,) = struct.unpack(">Q", header)
                raw = _read_exact(proc.stdout, size)
                response = pickle.loads(raw)
            except Exception as exc:  # noqa: BLE001 - a dead worker is retried next time
                self.close()
                raise WorkerJobError(f"worker {self.group} failed: {exc}") from exc
            self.last_used = time.monotonic()
            if not isinstance(response, dict) or not response.get("ok"):
                info = response if isinstance(response, dict) else {}
                raise WorkerJobError(
                    str(info.get("message") or "worker job failed"),
                    error_type=str(info.get("type") or ""),
                    code=info.get("code"),
                    reason=info.get("reason"),
                )
            return response.get("result")

    def close(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            proc.wait(timeout=3)
        except Exception:  # noqa: BLE001
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass


def _read_exact(stream: Any, size: int) -> bytes:
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            raise EOFError("worker closed the pipe")
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


_workers: dict[str, _Worker] = {}
_workers_lock = threading.Lock()
_reaper: threading.Thread | None = None


def _ensure_reaper() -> None:
    global _reaper
    if _reaper is not None and _reaper.is_alive():
        return
    def _loop() -> None:
        while True:
            time.sleep(min(30.0, _IDLE_S / 2.0))
            now = time.monotonic()
            with _workers_lock:
                items = list(_workers.values())
            for worker in items:
                if worker.proc is not None and now - worker.last_used >= _IDLE_S:
                    if worker.lock.acquire(blocking=False):
                        try:
                            worker.close()
                        finally:
                            worker.lock.release()
    _reaper = threading.Thread(target=_loop, name="eclipse-heavy-reaper", daemon=True)
    _reaper.start()


def run_job(group: str, job: str, payload: Any) -> Any:
    if _DISABLED:
        return _dispatch(group, job, payload)
    with _workers_lock:
        worker = _workers.get(group)
        if worker is None:
            worker = _Worker(group)
            _workers[group] = worker
    _ensure_reaper()
    return worker.call(job, payload)


def shutdown_workers() -> None:
    with _workers_lock:
        workers = list(_workers.values())
        _workers.clear()
    for worker in workers:
        worker.close()


async def run_quant_backtest(
    strategy: Any, dataset: Any, cfg: Any, symbols: Any, *,
    timeout: float, fallback: Any, use_worker: bool,
) -> Any:
    """Run a backtest in the quant worker (or inline when monkeypatched/disabled)."""
    if not use_worker or not worker_enabled():
        return await asyncio.wait_for(asyncio.to_thread(fallback), timeout=timeout)
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(
                run_job, "quant", "backtest", (strategy, dataset, cfg, symbols)
            ),
            timeout=timeout,
        )
    except WorkerJobError as exc:
        from .quant.errors import QuantError  # noqa: PLC0415

        raise QuantError(str(exc)) from exc


async def run_ml_experiment_job(
    arrays: Any, manifest: Any, config: Any, max_folds: Any, max_seconds: float, *,
    inline: bool, runner: Any, should_cancel: Any, on_progress: Any,
) -> Any:
    """Run ML training in the ml worker unless callbacks/cancel need inline."""
    if not inline and worker_enabled():
        return await asyncio.to_thread(
            run_job, "ml", "experiment",
            (arrays, manifest, config, max_folds, max_seconds),
        )
    return await asyncio.to_thread(
        runner, arrays, manifest, config,
        should_cancel=should_cancel, on_progress=on_progress,
        max_folds=max_folds, deadline=time.monotonic() + max_seconds,
    )


atexit.register(shutdown_workers)


def _dispatch(group: str, job: str, payload: Any) -> Any:
    if group == "charts" and job == "render":
        from .charts.render import _render_chart_with_interaction_inprocess  # noqa: PLC0415

        return _render_chart_with_interaction_inprocess(payload)
    if group == "charts" and job == "figure":
        from .charts.service import _build_chart_figure_inprocess  # noqa: PLC0415

        return _build_chart_figure_inprocess(payload)
    if group == "quant" and job == "backtest":
        from .quant.engine import run_backtest  # noqa: PLC0415

        strategy, dataset, cfg, symbols = payload
        return run_backtest(strategy, dataset, cfg, symbols=symbols)
    if group == "ml" and job == "experiment":
        import time as _time  # noqa: PLC0415

        from .ml.training import run_experiment  # noqa: PLC0415

        arrays, manifest, config, max_folds, max_seconds = payload
        return run_experiment(
            arrays, manifest, config, max_folds=max_folds,
            deadline=_time.monotonic() + float(max_seconds),
        )
    if group == "documents" and job == "build":
        from .documents.authoring import _build_inprocess  # noqa: PLC0415

        fmt, opts = payload
        return _build_inprocess(fmt, **opts)
    raise WorkerJobError(f"unknown worker job {group!r}/{job!r}")


def _serve(group: str) -> None:
    proto_in = sys.stdin.buffer
    proto_out = sys.stdout.buffer
    # Handlers may print/warn; keep the protocol stream binary-clean.
    sys.stdout = sys.stderr
    while True:
        try:
            header = _read_exact(proto_in, 8)
        except EOFError:
            return
        (size,) = struct.unpack(">Q", header)
        try:
            job, payload = pickle.loads(_read_exact(proto_in, size))
        except Exception:  # noqa: BLE001
            return
        try:
            result = _dispatch(group, job, payload)
            response: dict[str, Any] = {"ok": True, "result": result}
        except Exception as exc:  # noqa: BLE001 - serialize the refusal honestly
            response = {
                "ok": False,
                "type": type(exc).__name__,
                "message": str(exc),
                "code": getattr(exc, "code", None),
                "reason": getattr(exc, "reason", None),
            }
        raw = pickle.dumps(response, protocol=pickle.HIGHEST_PROTOCOL)
        proto_out.write(struct.pack(">Q", len(raw)) + raw)
        proto_out.flush()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("usage: python -m harness.heavy_worker <group>")
    _serve(sys.argv[1])
