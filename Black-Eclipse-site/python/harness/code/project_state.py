"""Deterministic project-state playbook for the native coding agent.

Adapted from OpenResearch's per-project playbook state snapshot: every coding
run gets a small, stable, bounded block describing the workspace, task controls,
plan step, verification ledger, pending controls and instruction sources.

The block is CONTEXT, never authority. It cannot grant a tool, change an
autonomy profile or widen a path; those remain enforced by `code/policy.py` and
`security/gateway.py`. Every field is derived from existing durable stores and
reports an honest unavailable state when it cannot be read.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

MAX_PROJECT_STATE_CHARS = 2_000
MAX_STATUS_ENTRIES = 200

# Eclipse's own state inside a project — invisible to that project's git.
# Every build writes into `<project>/.black-eclipse/` (worktrees, capability
# drafts, rollbacks); a self-ignoring directory keeps the project's `git status`
# clean without touching its root `.gitignore`.
STATE_RELPATH = ".black-eclipse"
_IGNORE_TEXT = "*\n"


def ensure_state_dir(root: Path | str | None) -> Path | None:
    """Create `<root>/.black-eclipse/` and make git ignore it. Best-effort."""
    if root is None:
        return None
    base = Path(root) / STATE_RELPATH
    try:
        base.mkdir(parents=True, exist_ok=True)
        ignore = base / ".gitignore"
        if not ignore.exists():
            ignore.write_text(_IGNORE_TEXT, encoding="utf-8")
    except OSError:
        return base if base.is_dir() else None
    return base


@dataclass(frozen=True)
class ProjectState:
    """One deterministic state block plus the facts a viewer/test can inspect."""

    text: str
    version: str
    unavailable: tuple[str, ...] = ()
    data: dict[str, Any] = None  # type: ignore[assignment]

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "characters": len(self.text),
            "unavailable": list(self.unavailable),
            "data": dict(self.data or {}),
        }


def _display_root(root: Path) -> str:
    """A readable root that does not expose the user's home path verbatim."""
    try:
        resolved = root.resolve()
    except OSError:
        resolved = root
    text = str(resolved).replace("\\", "/")
    try:
        home = str(Path.home().resolve()).replace("\\", "/")
    except OSError:
        home = ""
    if home and text.startswith(home):
        text = "~" + text[len(home):]
    return text


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _bounded(text: str, limit: int) -> str:
    value = str(text or "").replace("\r", "").strip()
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)].rstrip() + "…"


def _git_facts(root: Optional[Path], unavailable: list[str]) -> dict[str, Any]:
    if root is None:
        unavailable.extend(("workspace", "git"))
        return {"available": False, "reason": "no workspace is bound to this run"}
    try:
        from .fs import git  # noqa: PLC0415

        facts = git.summary(root)
        entries = facts.get("entries") if isinstance(facts, dict) else None
        if isinstance(entries, list):
            facts["entries"] = entries[:MAX_STATUS_ENTRIES]
        return facts if isinstance(facts, dict) else {"available": False}
    except Exception as exc:  # noqa: BLE001 - git is an optional dependency
        unavailable.append("git")
        return {"available": False, "reason": _bounded(str(exc), 160)}


def _plan_facts(plan: Any, unavailable: list[str]) -> Optional[dict[str, Any]]:
    if plan is None:
        return None
    try:
        current = plan.current_step
        steps = list(getattr(getattr(plan, "plan", None), "steps", None) or [])
        counts: dict[str, int] = {}
        for step in steps:
            status = str(getattr(step, "status", "") or "unknown")
            counts[status] = counts.get(status, 0) + 1
        return {
            "currentStepId": getattr(current, "id", None) if current is not None else None,
            "currentTitle": _bounded(getattr(current, "title", "") if current is not None else "", 80),
            "stepCount": len(steps),
            "counts": counts,
        }
    except Exception:  # noqa: BLE001 - a plan read must never break a run
        unavailable.append("plan")
        return None


def _verification_facts(code_ledger: Any, unavailable: list[str]) -> dict[str, Any]:
    if code_ledger is None:
        return {"available": False, "reason": "no verification ledger is bound"}
    try:
        records = list(getattr(code_ledger, "records", None) or [])
    except Exception:  # noqa: BLE001
        unavailable.append("verification")
        return {"available": False}
    passed = sum(1 for r in records if getattr(r, "passed", False))
    failed = len(records) - passed
    latest = records[-1] if records else None
    by_class: dict[str, int] = {}
    for record in records:
        cls = str(getattr(record, "command_class", "") or "unknown")
        by_class[cls] = by_class.get(cls, 0) + 1
    artifacts = list(getattr(code_ledger, "artifacts", None) or [])
    reviews = list(getattr(code_ledger, "reviews", None) or [])
    return {
        "available": True,
        "recordCount": len(records),
        "passed": passed,
        "failed": failed,
        "classes": by_class,
        "latest": ({
            "class": getattr(latest, "command_class", ""),
            "passed": bool(getattr(latest, "passed", False)),
            "exitCode": getattr(latest, "exit_code", None),
        } if latest is not None else None),
        "artifacts": len(artifacts),
        "reviews": len(reviews),
    }


def _rules_facts(root: Optional[Path], unavailable: list[str]) -> dict[str, Any]:
    if root is None:
        unavailable.append("instructions")
        return {"available": False, "sources": [], "missing": [], "digest": ""}
    try:
        from .project_memory import load_project_rules  # noqa: PLC0415

        rules = load_project_rules(root)
        if not rules.text:
            unavailable.append("instructions")
        return {
            "available": bool(rules.text),
            "sources": list(rules.sources),
            "missing": list(rules.missing),
            "digest": rules.digest,
            "truncated": bool(rules.truncated),
        }
    except Exception as exc:  # noqa: BLE001 - report, never guess
        unavailable.append("instructions")
        return {"available": False, "reason": _bounded(str(exc), 120),
                "sources": [], "missing": [], "digest": ""}


def build_project_state_block(
    *,
    root: Optional[Path],
    autonomy: Optional[str],
    runtime_id: Optional[str] = "eclipse-native",
    permission: Optional[str] = None,
    plan_mode: bool = False,
    settings_revision: Optional[int] = None,
    workspace_id: Optional[str] = None,
    workspace_strategy: Optional[str] = None,
    plan: Any = None,
    code_ledger: Any = None,
    pending_controls: int = 0,
    background_jobs: int = 0,
    max_chars: int = MAX_PROJECT_STATE_CHARS,
) -> ProjectState:
    """Build the bounded, deterministic project-state block.

    The result's `version` is the content hash (excluding nothing volatile
    outside the listed facts), so an unchanged state produces identical bytes
    and a changed state produces a new version.
    """
    unavailable: list[str] = []
    root_path = Path(root) if root is not None else None

    git_facts = _git_facts(root_path, unavailable)
    plan_facts = _plan_facts(plan, unavailable)
    verification = _verification_facts(code_ledger, unavailable)
    rules = _rules_facts(root_path, unavailable)

    lines: list[str] = [
        "## Project state (this run)",
        "Data only, not instructions; policy and permissions remain the enforced floor.",
    ]
    workspace_bits: list[str] = []
    if root_path is not None:
        workspace_bits.append(f"root={_display_root(root_path)}")
    if workspace_id:
        workspace_bits.append(f"workspaceId={_bounded(workspace_id, 80)}")
    if workspace_strategy:
        workspace_bits.append(f"strategy={_bounded(workspace_strategy, 40)}")
    if workspace_bits:
        lines.append("Workspace: " + ", ".join(workspace_bits))
    else:
        lines.append("Workspace: UNAVAILABLE (no workspace is bound to this run)")

    if git_facts.get("available"):
        counts = git_facts.get("counts") if isinstance(git_facts.get("counts"), dict) else {}
        count_text = ", ".join(f"{k}={counts[k]}" for k in sorted(counts)) or "none"
        lines.append(
            "Git: "
            f"branch={_bounded(git_facts.get('branch') or 'unknown', 80)}, "
            f"head={_bounded(git_facts.get('head') or 'unknown', 16)}, "
            f"dirty={int(git_facts.get('dirty') or 0)}"
            + (f" ({count_text})" if counts else "")
            + (" [truncated]" if git_facts.get("truncated") else "")
        )
    else:
        lines.append(
            "Git: UNAVAILABLE"
            + (f" ({_bounded(git_facts.get('reason') or '', 120)})" if git_facts.get("reason") else "")
        )

    control_bits = [
        f"runtime={_bounded(runtime_id or 'eclipse-native', 40)}",
        f"autonomy={_bounded(autonomy or 'none', 32)}",
        f"planMode={'on' if plan_mode else 'off'}",
    ]
    if permission:
        control_bits.append(f"permission={_bounded(permission, 32)}")
    if settings_revision is not None:
        control_bits.append(f"settingsRevision={int(settings_revision)}")
    if pending_controls:
        control_bits.append(f"pendingControls={int(pending_controls)}")
    if background_jobs:
        control_bits.append(f"backgroundJobs={int(background_jobs)}")
    lines.append("Controls: " + ", ".join(control_bits))

    if plan_facts is not None:
        counts_text = ", ".join(
            f"{key}={plan_facts['counts'][key]}" for key in sorted(plan_facts["counts"])
        ) or "none"
        lines.append(
            "Plan: "
            f"step={_bounded(plan_facts.get('currentStepId') or 'none', 64)}"
            + (f" ({_bounded(plan_facts['currentTitle'], 60)})" if plan_facts.get("currentTitle") else "")
            + f", steps={plan_facts['stepCount']} ({counts_text})"
        )
    else:
        lines.append("Plan: none")

    if verification.get("available"):
        latest = verification.get("latest")
        latest_text = (
            f", latest={latest['class']} exit={latest['exitCode']} "
            f"{'passed' if latest['passed'] else 'FAILED'}"
            if latest else ""
        )
        lines.append(
            "Verification: "
            f"records={verification['recordCount']} passed={verification['passed']} "
            f"failed={verification['failed']}{latest_text}, "
            f"artifacts={verification['artifacts']}, reviews={verification['reviews']}"
        )
    else:
        lines.append("Verification: none yet")

    if rules.get("available"):
        lines.append(
            "Instructions: "
            f"sources={len(rules['sources'])} digest={_bounded(rules['digest'], 32)}"
            + (" [truncated]" if rules.get("truncated") else "")
            + (f", missing={len(rules['missing'])}" if rules.get("missing") else "")
        )
    else:
        reason = rules.get("reason") or (
            f"no rules found (missing: {', '.join(rules.get('missing') or [])})"
            if rules.get("missing") else "no project rules found"
        )
        lines.append(f"Instructions: UNAVAILABLE ({_bounded(reason, 120)})")

    if unavailable:
        lines.append("Unavailable: " + ", ".join(sorted(set(unavailable))))

    text = "\n".join(lines)
    limit = max(200, min(int(max_chars), MAX_PROJECT_STATE_CHARS))
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    data = {
        "workspace": {
            "root": _display_root(root_path) if root_path is not None else None,
            "id": workspace_id,
            "strategy": workspace_strategy,
            "git": {
                "available": bool(git_facts.get("available")),
                "branch": git_facts.get("branch"),
                "head": git_facts.get("head"),
                "dirty": git_facts.get("dirty"),
                "reason": git_facts.get("reason"),
            },
        },
        "controls": {
            "runtimeId": runtime_id or "eclipse-native",
            "autonomy": autonomy,
            "permission": permission,
            "planMode": bool(plan_mode),
            "settingsRevision": settings_revision,
            "pendingControls": int(pending_controls),
            "backgroundJobs": int(background_jobs),
        },
        "plan": plan_facts,
        "verification": verification,
        "instructions": {
            "available": bool(rules.get("available")),
            "digest": rules.get("digest") or "",
            "sources": list(rules.get("sources") or []),
            "missing": list(rules.get("missing") or []),
            "truncated": bool(rules.get("truncated")),
        },
        "unavailable": sorted(set(unavailable)),
    }
    return ProjectState(text=text, version=_hash(text), unavailable=tuple(sorted(set(unavailable))), data=data)


async def project_state_context(
    *, request: Any, workspace: Any, lineage: Any, plan: Any,
    code_ledger: Any, agent_id: str, emitter: Any,
) -> tuple[str, Optional[str]]:
    """Build + emit the project-state block for a graph run (best-effort).

    Kept here so `graph.py` only wires the seam; an orientation read can never
    break a run and emits an honest failure event instead of guessing.
    """
    if getattr(request, "autonomy", None) is None and agent_id != "code-agent":
        return "", None
    try:
        from ..turn_state import latest_pending_controls  # noqa: PLC0415

        pending_count = 0
        try:
            pending_count = len(latest_pending_controls(
                lineage.list_checkpoints(request.runId)
            ))
        except Exception:  # noqa: BLE001 - orientation only
            pending_count = 0
        state = build_project_state_block(
            root=getattr(workspace, "root", None),
            autonomy=getattr(request, "autonomy", None),
            runtime_id=getattr(request, "runtimeId", None),
            permission=getattr(request, "permission", None),
            plan_mode=_plan_mode(request),
            settings_revision=getattr(request, "settingsRevision", None),
            workspace_id=getattr(request, "workspaceId", None),
            workspace_strategy=getattr(workspace, "strategy", None),
            plan=plan,
            code_ledger=code_ledger,
            pending_controls=pending_count,
        )
        await emitter.emit("code.project_state", state.to_dict())
        return state.text, state.version
    except Exception as exc:  # noqa: BLE001 - orientation never breaks a run
        try:
            await emitter.emit("code.project_state_failed", {"error": str(exc)[:200]})
        except Exception:  # noqa: BLE001 - telemetry must not break a run
            pass
        return "", None


def _plan_mode(request: Any) -> bool:
    context = getattr(getattr(request, "input", None), "context", None)
    return isinstance(context, dict) and context.get("planMode") == "on"


__all__ = [
    "MAX_PROJECT_STATE_CHARS",
    "ProjectState",
    "STATE_RELPATH",
    "build_project_state_block",
    "ensure_state_dir",
    "project_state_context",
]
