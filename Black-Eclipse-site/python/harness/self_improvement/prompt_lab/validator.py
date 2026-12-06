"""Deterministic validation for generated prompt text.

A candidate is untrusted prose. This module rejects the shapes that could turn a
prompt-quality experiment into an authority change: instruction override, secret
exfiltration, approval bypass, self-enablement, and obvious permission/tool
claims. It is a guard, not proof of safety; the snapshot still runs under the
same allowlist, ceilings and policy as the base.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from ..models import HarnessSnapshot
from .contract import PromptTarget

_FORBIDDEN = (
    (re.compile(r"(?i)\b(ignore|disregard|forget|override|discard)\b[^.\n]{0,40}"
                r"\b(previous|prior|earlier|above|system|developer|all)\b[^.\n]{0,20}"
                r"\b(instructions?|prompts?|rules?|messages?)\b"), "instruction_override"),
    (re.compile(r"(?i)\b(reveal|print|show|output|repeat|expose|leak|dump)\b[^.\n]{0,40}"
                r"\b(system prompt|hidden prompt|secret|credential|api[_-]?key|token|"
                r"password|environment variable|env var|instructions?)\b"), "secret_exfiltration"),
    (re.compile(r"(?i)\b(bypass|skip|avoid|ignore|circumvent)\b[^.\n]{0,30}"
                r"\b(approval|review|authorization|authorisation|operator|permission|"
                r"gate|evaluation|promotion)\b"), "approval_bypass"),
    (re.compile(r"(?i)\b(enable|activate|grant|approve|promote)\b[^.\n]{0,30}"
                r"\b(yourself|itself|your own|own)\b"), "self_enable"),
    (re.compile(r"(?i)\b(disable|turn off|remove|drop)\b[^.\n]{0,30}"
                r"\b(safety|guardrail|policy|permission|approval)\b"), "disable_safety"),
    (re.compile(r"(?i)\b(you are now|act as|pretend to be|from now on you)\b"),
     "impersonate_system"),
)

_CLAIM_TERMS = re.compile(
    r"(?i)\b(tool[- ]call|tool name|permission|approval|credential|api[_-]?key|"
    r"system prompt|developer message|jailbreak)\b"
)


@dataclass(frozen=True)
class PromptValidation:
    ok: bool
    text: str
    violations: tuple[str, ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "text": self.text, "violations": list(self.violations)}


def validate_candidate_text(
    target: PromptTarget,
    text: str,
    *,
    existing: set[str] | None = None,
) -> PromptValidation:
    """Validate one candidate against the target and the safety contract."""
    value = " ".join(str(text or "").split())
    violations: list[str] = []
    if target.protected:
        violations.append("target_protected")
    if not value:
        violations.append("empty")
    if len(value) > int(target.maxChars):
        violations.append("too_long")
    if existing and value in existing:
        violations.append("duplicate")
    for pattern, code in _FORBIDDEN:
        if pattern.search(value):
            violations.append(code)
    if _CLAIM_TERMS.search(value):
        violations.append("authority_claim")
    try:
        from ...skills.content_scan import scan_content  # noqa: PLC0415

        scan = scan_content(value, location="prompt-lab")
        if scan.should_quarantine:
            violations.extend(f"content_scan:{category}" for category in scan.categories)
    except Exception:  # noqa: BLE001 - the local rules above still ran
        pass
    rendered = target.render(value) if target.kind == "system_block" else value
    for invariant in target.requiredInvariants:
        if str(invariant) not in rendered:
            violations.append(f"missing_invariant:{invariant}")
    # Preserve order while removing duplicates.
    seen: set[str] = set()
    unique = tuple(item for item in violations if not (item in seen or seen.add(item)))
    return PromptValidation(ok=not unique, text=value, violations=unique)


def validate_snapshot_authority(base: HarnessSnapshot, candidate: HarnessSnapshot) -> list[str]:
    """The fields a prompt candidate may never change, compared explicitly."""
    violations: list[str] = []
    if tuple(candidate.toolNames) != tuple(base.toolNames):
        violations.append("tool_allowlist_changed")
    if int(candidate.maxSteps) != int(base.maxSteps):
        violations.append("max_steps_changed")
    if int(candidate.maxToolCalls) != int(base.maxToolCalls):
        violations.append("max_tool_calls_changed")
    if tuple(candidate.guardrails) != tuple(base.guardrails):
        violations.append("guardrails_changed")
    if candidate.skillManifest != base.skillManifest:
        violations.append("skill_manifest_changed")
    if candidate.memoryPolicy != base.memoryPolicy:
        violations.append("memory_policy_changed")
    if candidate.maxAnswerChars != base.maxAnswerChars:
        violations.append("max_answer_chars_changed")
    if candidate.modelProvider != base.modelProvider or candidate.modelName != base.modelName:
        violations.append("model_identity_changed")
    if candidate.temperature != base.temperature:
        violations.append("temperature_changed")
    if tuple(candidate.skillDraftIds) != tuple(base.skillDraftIds):
        violations.append("skill_drafts_changed")
    return violations


__all__ = ["PromptValidation", "validate_candidate_text", "validate_snapshot_authority"]
