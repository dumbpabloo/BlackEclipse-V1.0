"""Bounded run watcher and versioned status report for the native runtime.

Adapted from OpenResearch's watcher/status-report split: a cheap, deterministic
look over a bounded run digest (run row, latest checkpoint, pending operator
controls, verification ledger) plus user-declared stop/ask rules frozen on
launch. It is NOT a scheduler, a second event log or a second approval path:

  * the digest comes only from existing durable rows (`HarnessRun`,
    `RunCheckpoint`, `Ha...` tool executions, `McpApproval`);
  * flags are advice/telemetry and never stop a run on their own - only an
    explicit frozen `WatchRule` (or an operator choice) can name stop/ask;
  * a report is derived text, bounded and content-hashed; it is never persisted
    as a second copy of the run.

Routes render it read-only (`GET /code/tasks/{id}/status`).
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable, Mapping, Optional

from ..turn_state import (
    latest_pending_controls,
    pending_approval_controls,
)

MAX_FLAGS = 20
MAX_RULE_REASON = 160
DEFAULT_MAX_REPORT_CHARS = 1_400


@dataclass(frozen=True)
class WatchRule:
    """A rule frozen at launch: match a flag kind and choose ask or stop."""

    flag_kind: str
    action: str = "ask"  # "ask" | "stop"
    reason: str = ""

    def to_dict(self) -> dict[str, str]:
        return {
            "flagKind": self.flag_kind,
            "action": self.action,
            "reason": str(self.reason or "")[:MAX_RULE_REASON],
        }

    @classmethod
    def from_dict(cls, data: Any) -> Optional["WatchRule"]:
        if not isinstance(data, dict):
            return None
        kind = str(data.get("flagKind") or data.get("flag_kind") or "").strip()
        action = str(data.get("action") or "ask").strip().lower()
        if not kind or action not in ("ask", "stop"):
            return None
        return cls(flag_kind=kind, action=action, reason=str(data.get("reason") or ""))

    def matches(self, flag: Mapping[str, Any]) -> bool:
        return str(flag.get("kind") or "") == self.flag_kind


def _iso_epoch(value: Any) -> Optional[float]:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def _finite_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value))
    return True


@dataclass(frozen=True)
class RunSnapshot:
    """The bounded digest one look is computed from (no payloads/secrets)."""

    run_id: str
    status: str
    step: int = 0
    model_steps: int = 0
    tool_calls: int = 0
    tool_errors: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    latest_checkpoint_kind: Optional[str] = None
    latest_checkpoint_id: Optional[str] = None
    pending_controls: tuple[dict[str, Any], ...] = ()
    verification: Optional[dict[str, Any]] = None
    error_code: Optional[str] = None
    error_codes: tuple[str, ...] = ()
    updated_at: Optional[str] = None
    idle_seconds: Optional[float] = None
    metrics: dict[str, Any] = field(default_factory=dict)
    unavailable: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "runId": self.run_id,
            "status": self.status,
            "step": self.step,
            "modelSteps": self.model_steps,
            "toolCalls": self.tool_calls,
            "toolErrors": self.tool_errors,
            "promptTokens": self.prompt_tokens,
            "completionTokens": self.completion_tokens,
            "latestCheckpointKind": self.latest_checkpoint_kind,
            "latestCheckpointId": self.latest_checkpoint_id,
            "pendingControls": [dict(item) for item in self.pending_controls],
            "verification": self.verification,
            "errorCode": self.error_code,
            "errorCodes": list(self.error_codes),
            "updatedAt": self.updated_at,
            "idleSeconds": self.idle_seconds,
            "metrics": dict(self.metrics),
            "unavailable": list(self.unavailable),
        }

    @property
    def digest(self) -> str:
        raw = json.dumps(self.to_dict(), sort_keys=True, default=str,
                         separators=(",", ":"))
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def build_run_snapshot(
    store: Any,
    lineage: Any,
    run_id: str,
    *,
    approvals: Any = None,
    metrics: Optional[Mapping[str, Any]] = None,
    now: Optional[float] = None,
) -> Optional[RunSnapshot]:
    """Read one bounded digest from existing durable stores; None if no run."""
    try:
        run = store.get_run(run_id)
    except Exception:  # noqa: BLE001 - read-only derivation
        return None
    if run is None:
        return None
    unavailable: list[str] = []
    try:
        checkpoints = list(lineage.list_checkpoints(run_id) or [])
    except Exception:  # noqa: BLE001
        checkpoints = []
        unavailable.append("checkpoints")
    latest = checkpoints[-1] if checkpoints else None
    payload = latest.get("payload") if isinstance(latest, dict) else {}
    step = int((payload or {}).get("step") or 0)
    pending: list[dict[str, Any]] = list(latest_pending_controls(checkpoints))
    if not pending:
        pending = pending_approval_controls(
            approvals, run_id, step_index=step, limit=20,
        )
    errors: list[str] = []
    seen_errors: set[str] = set()
    for checkpoint in checkpoints[-50:]:
        cpayload = checkpoint.get("payload") if isinstance(checkpoint, dict) else {}
        err = (cpayload or {}).get("error") if isinstance(cpayload, dict) else None
        code = str((err or {}).get("code") or "").strip() if isinstance(err, dict) else ""
        if code and code not in seen_errors:
            seen_errors.add(code)
            errors.append(code)
    row_error = run.get("error")
    error_code = (
        str(row_error.get("code") or "").strip()
        if isinstance(row_error, dict) else None
    ) or None
    if error_code and error_code not in seen_errors:
        errors.append(error_code)
    verification = run.get("codeVerification")
    updated_at = run.get("updatedAt") or run.get("finishedAt")
    idle_seconds = None
    if now is not None:
        epoch = _iso_epoch(updated_at)
        if epoch is not None:
            idle_seconds = max(0.0, float(now) - epoch)
    prompt_tokens = int(run.get("promptTokens") or 0)
    completion_tokens = int(run.get("completionTokens") or 0)
    base_metrics: dict[str, Any] = {
        "promptTokens": prompt_tokens,
        "completionTokens": completion_tokens,
        "totalTokens": int(run.get("totalTokens") or (prompt_tokens + completion_tokens)),
        "toolErrors": int(run.get("toolErrors") or 0),
    }
    if isinstance(metrics, Mapping):
        base_metrics.update(dict(metrics))
    return RunSnapshot(
        run_id=run_id,
        status=str(run.get("status") or "unknown"),
        step=step,
        model_steps=int(run.get("modelSteps") or 0),
        tool_calls=int(run.get("toolCalls") or 0),
        tool_errors=int(run.get("toolErrors") or 0),
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        latest_checkpoint_kind=(latest or {}).get("kind"),
        latest_checkpoint_id=(latest or {}).get("id"),
        pending_controls=tuple(pending[:20]),
        verification=verification if isinstance(verification, dict) else None,
        error_code=error_code,
        error_codes=tuple(errors[:20]),
        updated_at=updated_at,
        idle_seconds=idle_seconds,
        metrics=base_metrics,
        unavailable=tuple(unavailable),
    )


def _flag(kind: str, message: str, **extra: Any) -> dict[str, Any]:
    data = {"kind": kind, "message": str(message)[:240]}
    data.update(extra)
    return data


def detect_non_finite(metrics: Mapping[str, Any], *, prefix: str = "") -> list[dict[str, Any]]:
    """Flag NaN/Infinity anywhere in a bounded metrics mapping (never stop)."""
    out: list[dict[str, Any]] = []
    for key in sorted(metrics)[:100]:
        value = metrics[key]
        path = f"{prefix}.{key}" if prefix else str(key)
        if isinstance(value, Mapping):
            out.extend(detect_non_finite(value, prefix=path))
        elif not _finite_number(value):
            out.append(_flag("non_finite", f"{path} is not a finite number", metric=path))
        if len(out) >= MAX_FLAGS:
            break
    return out[:MAX_FLAGS]


def detect_regressions(
    current: Mapping[str, Any], parent: Mapping[str, Any],
    *, directions: Optional[Mapping[str, str]] = None,
) -> list[dict[str, Any]]:
    """Flag metrics worse than the parent run (`directions`: up|down)."""
    out: list[dict[str, Any]] = []
    directions = directions or {}
    for key in sorted(set(current) & set(parent))[:100]:
        cur, base = current[key], parent[key]
        if isinstance(cur, bool) or isinstance(base, bool):
            continue
        if not isinstance(cur, (int, float)) or not isinstance(base, (int, float)):
            continue
        if not (math.isfinite(float(cur)) and math.isfinite(float(base))):
            continue
        direction = str(directions.get(key) or "up").lower()
        worse = float(cur) < float(base) if direction != "down" else float(cur) > float(base)
        if worse:
            out.append(_flag(
                "regression", f"{key} regressed vs parent ({base} -> {cur})",
                metric=str(key), parent=base, value=cur, direction=direction,
            ))
    return out[:MAX_FLAGS]


def evaluate_watch(
    snapshot: RunSnapshot,
    *,
    rules: Iterable[WatchRule] = (),
    previous: Optional[RunSnapshot] = None,
    parent_metrics: Optional[Mapping[str, Any]] = None,
    metric_directions: Optional[Mapping[str, str]] = None,
    stall_seconds: float = 180.0,
) -> dict[str, Any]:
    """Pure watch evaluation: flags + the rule/choice action.

    Flags never stop automatically. Only a matching frozen rule with
    `action="stop"` yields `stop`; no rule with `ask` yields `report`.
    """
    flags: list[dict[str, Any]] = []
    flags.extend(detect_non_finite(snapshot.metrics))
    if (
        snapshot.status in ("created", "running")
        and snapshot.idle_seconds is not None
        and snapshot.idle_seconds >= max(1.0, float(stall_seconds))
    ):
        flags.append(_flag(
            "stall", f"no progress for {int(snapshot.idle_seconds)}s",
            idleSeconds=snapshot.idle_seconds,
        ))
    if parent_metrics:
        flags.extend(detect_regressions(
            snapshot.metrics, parent_metrics, directions=metric_directions,
        ))
    known = set(previous.error_codes) if previous is not None else set()
    new_errors = [code for code in snapshot.error_codes if code not in known]
    if previous is not None:
        for code in new_errors:
            flags.append(_flag("new_error", f"new error kind {code}", code=code))
    if snapshot.pending_controls:
        flags.append(_flag(
            "pending_control",
            f"{len(snapshot.pending_controls)} control(s) await the operator",
            count=len(snapshot.pending_controls),
        ))
    frozen_rules = [rule for rule in rules if isinstance(rule, WatchRule)]
    action = "report"
    matched: list[dict[str, str]] = []
    for rule in frozen_rules:
        if not any(rule.matches(flag) for flag in flags):
            continue
        matched.append(rule.to_dict())
        if rule.action == "stop":
            action = "stop"
        elif action != "stop":
            action = "ask"
    return {
        "runId": snapshot.run_id,
        "digest": snapshot.digest,
        "flags": flags[:MAX_FLAGS],
        "rules": matched,
        "action": action,
        "stopsRun": action == "stop",
    }


def _report_line(snapshot: RunSnapshot, flags: list[dict[str, Any]], action: str) -> str:
    pending = len(snapshot.pending_controls)
    parts = [
        f"status={snapshot.status}",
        f"step={snapshot.step}",
        f"tools={snapshot.tool_calls}",
        f"toolErrors={snapshot.tool_errors}",
        f"tokens={snapshot.prompt_tokens + snapshot.completion_tokens}",
    ]
    if snapshot.latest_checkpoint_kind:
        parts.append(f"boundary={snapshot.latest_checkpoint_kind}")
    if pending:
        parts.append(f"pending={pending}")
    if snapshot.error_code:
        parts.append(f"error={snapshot.error_code}")
    parts.append(f"action={action}")
    return "Run " + snapshot.run_id + ": " + ", ".join(parts)


def build_status_report(
    snapshot: RunSnapshot,
    evaluation: Mapping[str, Any],
    *,
    previous: Optional[dict[str, Any]] = None,
    max_chars: int = DEFAULT_MAX_REPORT_CHARS,
) -> dict[str, Any]:
    """Build a deterministic, bounded status report (same facts -> same bytes)."""
    limit = max(200, min(int(max_chars), DEFAULT_MAX_REPORT_CHARS))
    flags = list(evaluation.get("flags") or [])
    action = str(evaluation.get("action") or "report")
    lines = [_report_line(snapshot, flags, action)]
    verification = snapshot.verification or {}
    if isinstance(verification, dict) and verification:
        repair = verification.get("repair") if isinstance(
            verification.get("repair"), dict,
        ) else {}
        lines.append(
            "Verification: "
            f"repair={repair.get('status') or 'not_run'}, "
            f"checks={len(verification.get('checks') or [])}"
        )
    if snapshot.unavailable:
        lines.append("Unavailable: " + ", ".join(sorted(snapshot.unavailable)))
    for flag in flags[:MAX_FLAGS]:
        lines.append(f"- [{flag.get('kind')}] {flag.get('message')}")
    if snapshot.metrics:
        metric_text = ", ".join(
            f"{key}={snapshot.metrics[key]}" for key in sorted(snapshot.metrics)[:20]
        )
        lines.append("Metrics: " + metric_text)
    text = "\n".join(lines)
    condensed = len(text) > limit
    if condensed:
        # Keep the run line + first flags within budget; stop at a line edge.
        kept: list[str] = []
        used = 0
        for line in lines:
            candidate = len(line) + (1 if kept else 0)
            if used + candidate > limit - 20:
                break
            kept.append(line)
            used += candidate
        marker = "\n…(condensed)"
        if not kept:
            text = text[: limit - len(marker) - 1] + marker
        else:
            text = "\n".join(kept)[: limit - len(marker) - 1].rstrip() + marker
    version = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
    previous_version = (
        previous.get("version") if isinstance(previous, dict) else None
    )
    return {
        "runId": snapshot.run_id,
        "version": version,
        "previousVersion": previous_version,
        "text": text,
        "condensed": condensed,
        "characters": len(text),
        "digest": snapshot.digest,
        "flags": flags,
        "action": action,
    }


class RunWatcher:
    """Change-triggered looks over one run; unchanged digest reuses the report."""

    def __init__(self, *, rules: Iterable[WatchRule] = (), max_report_chars: int = 1400) -> None:
        self.rules = tuple(rule for rule in rules if isinstance(rule, WatchRule))
        self.max_report_chars = max(200, min(int(max_report_chars), 1400))
        self._last_digest: Optional[str] = None
        self._last_report: Optional[dict[str, Any]] = None
        self._last_snapshot: Optional[RunSnapshot] = None

    def look(
        self,
        snapshot: RunSnapshot,
        *,
        parent_metrics: Optional[Mapping[str, Any]] = None,
        metric_directions: Optional[Mapping[str, str]] = None,
        force: bool = False,
    ) -> dict[str, Any]:
        digest = snapshot.digest
        if not force and self._last_report is not None and digest == self._last_digest:
            return {
                "changed": False,
                "evaluation": {"runId": snapshot.run_id, "digest": digest,
                               "flags": [], "rules": [], "action": "report",
                               "stopsRun": False},
                "report": self._last_report,
            }
        previous_snapshot = getattr(self, "_last_snapshot", None)
        evaluation = evaluate_watch(
            snapshot, rules=self.rules, previous=previous_snapshot,
            parent_metrics=parent_metrics, metric_directions=metric_directions,
        )
        report = build_status_report(
            snapshot, evaluation, previous=self._last_report,
            max_chars=self.max_report_chars,
        )
        self._last_digest = digest
        self._last_snapshot = snapshot
        self._last_report = report
        return {"changed": True, "evaluation": evaluation, "report": report}


__all__ = [
    "DEFAULT_MAX_REPORT_CHARS",
    "RunSnapshot",
    "RunWatcher",
    "WatchRule",
    "build_run_snapshot",
    "build_status_report",
    "detect_non_finite",
    "detect_regressions",
    "evaluate_watch",
]
