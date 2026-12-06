"""Human-readable Prompt Lab reports.

A report always names the target, tier, model identity (when known), the
baseline, every measured candidate and the stop reason. It never turns an
unmeasured candidate into a win.
"""

from __future__ import annotations

from typing import Any

from .contract import score_bucket
from .loop import PromptSession


def session_to_dict(session: PromptSession) -> dict[str, Any]:
    return session.to_dict()


def _fmt_score(value: Any, buckets: int = 100) -> str:
    if value is None:
        return "UNKNOWN"
    bucket = score_bucket(float(value), buckets)
    return f"{float(value):.4f} ({bucket}/{buckets})"


def render_markdown(session: PromptSession) -> str:
    best = session.best()
    buckets = session.config.scoreBuckets
    lines = [
        "# Prompt Lab session",
        "",
        f"- session: `{session.id}`",
        f"- target: `{session.target.id}` ({session.target.kind})",
        f"- status: **{session.status}**",
        f"- stop reason: `{session.stopReason or 'none'}`",
        f"- tier: `{'live' if session.config.live else 'scripted'}`",
        f"- baseline: {_fmt_score(session.baselineScore, buckets)}",
        f"- best: {_fmt_score(session.best_score(), buckets)}",
        f"- candidates measured: {len(session.trajectory.measured())}",
        f"- cost: {session.cost_usd() if session.cost_usd() is not None else 'UNKNOWN'}",
        f"- tokens: {session.total_tokens() if session.total_tokens() is not None else 'UNKNOWN'}",
        "",
        "## Trajectory",
        "",
        "| step | score | bucket | measured | status | text |",
        "|---|---|---|---|---|---|",
    ]
    for candidate in session.trajectory.ranked():
        text = " ".join(candidate.text.split())
        if len(text) > 120:
            text = text[:117] + "..."
        bucket = score_bucket(candidate.score, buckets)
        lines.append(
            f"| {candidate.step} | "
            f"{candidate.score if candidate.measured else 'UNKNOWN'} | "
            f"{bucket if bucket is not None else 'UNKNOWN'} | "
            f"{candidate.measured} | {candidate.status} | {text} |"
        )
    lines += [
        "",
        "## Best candidate",
        "",
        "```text",
        best.text if best is not None else "(no measured best)",
        "```",
        "",
        "## Step summary",
        "",
        "| step | generated | scored | best | mean |",
        "|---|---|---|---|---|",
    ]
    for record in session.stepRecords:
        lines.append(
            f"| {record.get('step')} | {record.get('generated')} | "
            f"{record.get('scored')} | {record.get('bestScore')} | "
            f"{record.get('meanScore')} |"
        )
    lines += [
        "",
        "> A winner is evidence for an inert surface candidate. The lab never "
        "activates a prompt and never lands a change.",
    ]
    return "\n".join(lines)


__all__ = ["render_markdown", "session_to_dict"]
