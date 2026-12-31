"""Self-hosting safety (Track B) — landing a change in Eclipse's OWN running code.

Every other capability edits a DISPOSABLE worktree and promotes text into the
checkout. This module is the extra discipline for a change that reaches Eclipse's
own **live** code, where a generic coding task has no equivalent hazards:

  * a change under `python/harness/**` only takes effect after a RUNTIME RESTART,
    and a bad one can crash the process (the "503 runtime unavailable" path) —
    so a runtime change is applied, restarted, HEALTH-CHECKED, and put back
    automatically if the app does not come back;
  * a change under `src/**` can break the front-end build — flagged as needing a
    build gate;
  * a change to an AUTHORITY path (`code/policy.py`, `code/authorizers.py`,
    `mcp/approvals.py`, `skills/permissions.py`) could alter Eclipse's own
    permissions if hot-swapped — so it is REFUSED here, never applied live.

`classify_landing` is pure and deterministic. `guarded_land` orchestrates
apply → (restart) → verify → rollback, with every side effect INJECTED, so the
policy is tested without a live process. The actual process restart is the ONE
thin seam (`restart`), owned by the front door / `scripts/doctor.js` — the runtime
cannot cleanly restart itself.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional

from . import promotion

# A change here only takes effect after the Python runtime restarts.
RUNTIME_PREFIXES: tuple[str, ...] = ("python/harness/",)
# A change here requires rebuilding the Vite SPA (`dist-spa/`).
FRONTEND_PREFIXES: tuple[str, ...] = ("src/",)
# A change here requires rebuilding the native Rust/Tauri layer (`be-server` / shell).
NATIVE_PREFIXES: tuple[str, ...] = ("rust/", "desktop/")

# Paths whose live reload could change Eclipse's own authority. Never hot-swapped:
# a self-host landing that touches one is refused (a restart-only, operator-driven
# change is the only way — and that is not this path).
AUTHORITY_PATHS: tuple[str, ...] = (
    "python/harness/code/policy.py",
    "python/harness/code/authorizers.py",
    "python/harness/mcp/approvals.py",
    "python/harness/skills/permissions.py",
    "python/harness/security/floor.py",
    "python/harness/security/gateway.py",
    "scripts/lib/update-verify.js",
)


class SelfHostError(Exception):
    """A self-host landing was refused or failed. `code` is stable."""

    def __init__(self, code: str, reason: str) -> None:
        super().__init__(reason)
        self.code = code
        self.reason = reason


def _norm(rel: str) -> str:
    text = str(rel).replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text


@dataclass(frozen=True)
class LandingVerdict:
    restartRequired: bool  # noqa: N815 - matches the JSON wire shape
    buildRequired: bool  # noqa: N815
    authorities: tuple[str, ...]
    nativeBuildRequired: bool = False  # noqa: N815

    @property
    def refused(self) -> bool:
        return bool(self.authorities)

    def to_dict(self) -> dict[str, Any]:
        return {
            "restartRequired": self.restartRequired,
            "buildRequired": self.buildRequired,
            "nativeBuildRequired": self.nativeBuildRequired,
            "authorities": list(self.authorities),
        }


def classify_landing(paths: Iterable[str]) -> LandingVerdict:
    """Classify a promoted file set for self-host landing. Pure, no side effects."""
    restart = False
    build = False
    native_build = False
    authorities: set[str] = set()
    for raw in paths:
        rel = _norm(raw)
        if rel in AUTHORITY_PATHS:
            authorities.add(rel)
        if rel.startswith(RUNTIME_PREFIXES):
            restart = True
        if rel.startswith(FRONTEND_PREFIXES):
            build = True
        if rel.startswith(NATIVE_PREFIXES):
            native_build = True
    return LandingVerdict(
        restartRequired=restart, buildRequired=build,
        authorities=tuple(sorted(authorities)),
        nativeBuildRequired=native_build,
    )


@dataclass(frozen=True)
class LandingPlan:
    """How a landed change reaches the running app, as ordered steps.

    The plan is the process-boundary contract: a runtime change restarts only
    the BUILDER, a front-end change builds only the TARGET, a native change
    rebuilds the Rust/Tauri shell, and an authority change is not a live landing
    at all - it exits through maintenance mode.
    """

    steps: tuple[str, ...]
    restartRequired: bool  # noqa: N815 - matches the wire shape
    buildRequired: bool  # noqa: N815
    maintenanceRequired: bool  # noqa: N815
    authorities: tuple[str, ...]
    previewChannelAvailable: bool = False  # noqa: N815
    nativeBuildRequired: bool = False  # noqa: N815

    def to_dict(self) -> dict[str, Any]:
        return {
            "steps": list(self.steps),
            "restartRequired": self.restartRequired,
            "buildRequired": self.buildRequired,
            "nativeBuildRequired": self.nativeBuildRequired,
            "maintenanceRequired": self.maintenanceRequired,
            "authorities": list(self.authorities),
            "previewChannelAvailable": self.previewChannelAvailable,
        }


def plan_landing(paths: Iterable[str]) -> LandingPlan:
    """Classify a file set into the ordered landing steps. Pure."""
    verdict = classify_landing(paths)
    if verdict.refused:
        return LandingPlan(
            steps=("maintenance",), restartRequired=False, buildRequired=False,
            maintenanceRequired=True, authorities=verdict.authorities,
            previewChannelAvailable=False, nativeBuildRequired=False,
        )
    steps: list[str] = ["apply"]
    if verdict.restartRequired:
        steps.append("restart_builder")
    if verdict.buildRequired:
        steps.append("build_frontend")
    if verdict.nativeBuildRequired:
        steps.append("build_native")
    steps.append("health")
    return LandingPlan(
        steps=tuple(steps), restartRequired=verdict.restartRequired,
        buildRequired=verdict.buildRequired, maintenanceRequired=False,
        authorities=(), previewChannelAvailable=verdict.buildRequired,
        nativeBuildRequired=verdict.nativeBuildRequired,
    )


def preflight_python_syntax(preview: dict[str, Any]) -> list[dict[str, Any]]:
    """Parse every created/edited runtime `.py` file (`python/harness/**`) BEFORE applying.

    Pure static check (no import/exec). Catches syntax errors before a live
    `python/harness/**` file can be overwritten and brick the runtime.
    """
    import ast  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    worktree_raw = str(preview.get("worktreeRoot") or "").strip()
    if not worktree_raw:
        return []
    worktree_root = Path(worktree_raw)
    errors: list[dict[str, Any]] = []
    for item in preview.get("files") or []:
        if not isinstance(item, dict):
            continue
        op = str(item.get("op") or "")
        rel = _norm(str(item.get("path") or ""))
        if op == "delete" or not rel.endswith(".py") or not rel.startswith(RUNTIME_PREFIXES):
            continue
        candidate = worktree_root / rel
        if not candidate.is_file():
            continue
        try:
            source = candidate.read_text(encoding="utf-8")
            ast.parse(source, filename=rel)
        except SyntaxError as exc:
            errors.append({
                "path": rel,
                "line": exc.lineno,
                "offset": exc.offset,
                "message": exc.msg or str(exc),
            })
        except OSError as exc:
            errors.append({"path": rel, "line": None, "offset": None, "message": str(exc)})
    return errors


def preflight_python_boot(
    preview: dict[str, Any], *, timeout_s: int = 15,
) -> dict[str, Any]:
    """Shadow-import modified `python/harness/**` modules from the worktree in a
    fresh subprocess BEFORE touching the live checkout.

    Catches ImportError, NameError, missing symbols, and top-level crash bugs
    with zero downtime to the running harness. Skips cleanly on minimal fixture
    repos that don't contain the full `python/harness/__init__.py` package.
    """
    import subprocess  # noqa: PLC0415
    import sys  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    worktree_raw = str(preview.get("worktreeRoot") or "").strip()
    if not worktree_raw:
        return {"ok": True, "checked": [], "skipped": True}
    worktree_root = Path(worktree_raw)
    py_root = worktree_root / "python"
    if not (py_root / "harness" / "__init__.py").is_file():
        return {"ok": True, "checked": [], "skipped": True}

    modules: list[str] = []
    for item in preview.get("files") or []:
        if not isinstance(item, dict):
            continue
        op = str(item.get("op") or "")
        rel = _norm(str(item.get("path") or ""))
        if op == "delete" or not rel.endswith(".py") or not rel.startswith(RUNTIME_PREFIXES):
            continue
        stem = rel[len("python/"): -len(".py")].replace("/", ".")
        if stem.endswith(".__init__"):
            stem = stem[: -len(".__init__")]
        if stem and all(part.isidentifier() for part in stem.split(".")):
            modules.append(stem)

    if not modules:
        return {"ok": True, "checked": [], "skipped": True}

    script = (
        "import importlib, json, sys\n"
        "sys.path.insert(0, sys.argv[1])\n"
        "mods = json.loads(sys.argv[2])\n"
        "for m in mods:\n"
        "    importlib.import_module(m)\n"
    )
    try:
        completed = subprocess.run(
            [sys.executable, "-c", script, str(py_root), __import__("json").dumps(modules)],
            cwd=str(worktree_root),
            capture_output=True,
            text=True,
            timeout=timeout_s,
            shell=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "checked": modules,
            "error": f"Shadow import timed out after {timeout_s}s for {', '.join(modules[:3])}",
        }
    except OSError as exc:
        return {"ok": False, "checked": modules, "error": str(exc)}

    if completed.returncode != 0:
        tail = ((completed.stderr or "") + "\n" + (completed.stdout or "")).strip()[-1_500:]
        return {"ok": False, "checked": modules, "error": tail or "shadow import failed"}
    return {"ok": True, "checked": modules, "skipped": False}


def export_maintenance_preview(preview: dict[str, Any], checkout: Any) -> Any:
    """Persist a preview JSON for offline `npm run self:maintenance`."""
    import json  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    digest = str(preview.get("previewDigest") or "").strip()
    if not digest:
        raise SelfHostError("MISSING_DIGEST", "The preview has no digest.")
    target_dir = Path(checkout) / ".black-eclipse" / "maintenance"
    target_dir.mkdir(parents=True, exist_ok=True)
    safe_id = "".join(ch for ch in digest[:16] if ch.isalnum() or ch in ("-", "_")) or "preview"
    target = target_dir / f"{safe_id}.json"
    target.write_text(json.dumps(preview, indent=2), encoding="utf-8")
    return target


def _default_apply(preview: dict[str, Any]) -> dict[str, Any]:
    return promotion.apply_promotion(preview)

def _default_rollback(rollback_id: str) -> dict[str, Any]:
    return promotion.rollback_promotion(rollback_id)


def guarded_land(
    preview: dict[str, Any],
    *,
    verify: Optional[Callable[[], bool]] = None,
    restart: Optional[Callable[[], Any]] = None,
    apply: Optional[Callable[[dict[str, Any]], dict[str, Any]]] = None,
    rollback: Optional[Callable[[str], dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Apply a reviewed change with the self-host safety gate.

    Order: classify → refuse an authority change → apply → restart (when the
    change is runtime code) → `verify()` → on a failed verify, ROLL BACK and raise.
    A change touching neither the runtime nor the front end is a plain apply with
    no gate. `verify` is the health probe (runtime) or the build check (front end);
    when it is None there is nothing to prove, so the apply stands.
    """
    files = list(preview.get("files") or [])
    verdict = classify_landing([str(f.get("path") or "") for f in files])
    if verdict.refused:
        raise SelfHostError(
            "SELFHOST_AUTHORITY_REFUSED",
            "Eclipse won't change its own approval or policy code in a running app.",
        )

    do_apply = apply or _default_apply
    do_rollback = rollback or _default_rollback

    result = do_apply(preview)
    rollback_id = str(result.get("rollbackId") or "")

    if verdict.restartRequired and restart is not None:
        restart()

    if verify is not None:
        try:
            healthy = bool(verify())
        except Exception:  # noqa: BLE001 - a failing probe is a failed verification
            healthy = False
        if not healthy:
            if rollback_id:
                try:
                    do_rollback(rollback_id)
                except Exception:  # noqa: BLE001 - a failed rollback is still a refusal
                    pass
            raise SelfHostError(
                "SELFHOST_VERIFY_FAILED",
                "The app didn't come back healthy, so Eclipse put the change back.",
            )

    return {
        "ok": True,
        "restartRequired": verdict.restartRequired,
        "buildRequired": verdict.buildRequired,
        "rollbackId": rollback_id or None,
        "filesChanged": int(result.get("filesChanged") or 0),
        "verified": verify is not None,
    }


__all__ = [
    "AUTHORITY_PATHS",
    "FRONTEND_PREFIXES",
    "NATIVE_PREFIXES",
    "RUNTIME_PREFIXES",
    "LandingPlan",
    "LandingVerdict",
    "SelfHostError",
    "classify_landing",
    "export_maintenance_preview",
    "guarded_land",
    "plan_landing",
    "preflight_python_boot",
    "preflight_python_syntax",
]
