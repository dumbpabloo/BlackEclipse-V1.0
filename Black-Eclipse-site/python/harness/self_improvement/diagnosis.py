"""Diagnose a missing capability from recorded failures, then hand it to the guard.

The Darwin Gödel Machine's self-modification step is not "tune an existing
knob". It is: read the evaluation logs, name ONE capability the agent lacks, and
implement that capability in its own repository. RSL could validate a proposal
but never *produced* one from evidence: `proposer.py` explicitly works on
operator-supplied operations against a known target.

This module closes that seam and nothing else. A `Diagnosis` is INERT. It owns
no authority, writes nothing, and never decides acceptance. `to_candidate()`
returns the same mapping `proposer.propose_many` / `propose_variants` already
validate, so the frozen-target denylist, the instrumentation guard and
`code/evolution.propose_ops` all still run. The model is called only through the
one runtime path (`proposer_model.invoke_model`), and an unconfigured provider is
a refusal, never a fabricated diagnosis.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence

from ..model_runtime.structured import StructuredOutputManager
from .instrumentation import EvidenceIntegrityError, assert_evidence_integrity
from .proposer_model import invoke_model, model_settings_from_env
from .security import RSLTargetError, assert_landable_target

MAX_EVIDENCE = 8
MAX_DETAIL_CHARS = 700
MAX_MAP_ENTRIES = 40
MAX_TOOLS = 40

CAPABILITIES: tuple[str, ...] = (
    "tool", "workflow", "context", "prompt", "guardrail", "memory", "other",
)

DIAGNOSIS_UNAVAILABLE = "DIAGNOSIS_UNAVAILABLE"
DIAGNOSIS_INVALID = "DIAGNOSIS_INVALID"
DIAGNOSIS_NO_EVIDENCE = "DIAGNOSIS_NO_EVIDENCE"
DIAGNOSIS_FROZEN_TARGET = "DIAGNOSIS_FROZEN_TARGET"

_OP_SCHEMA = {
    "type": "object",
    "required": ["op", "path", "reason"],
    "properties": {
        "op": {
            "type": "string",
            "enum": ["create", "replace", "delete", "move", "overwrite"],
        },
        "path": {"type": "string", "minLength": 1, "maxLength": 512},
        "reason": {"type": "string", "maxLength": 500},
        "content": {"type": "string"},
        "old": {"type": "string"},
        "new": {"type": "string"},
        "fromPath": {"type": "string"},
    },
}

DIAGNOSIS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["problemStatement", "targetPath", "capability", "ops", "rationale"],
    "properties": {
        "problemStatement": {"type": "string", "minLength": 8, "maxLength": 1500},
        "targetPath": {"type": "string", "minLength": 1, "maxLength": 512},
        "capability": {"type": "string", "enum": list(CAPABILITIES)},
        "ops": {
            "type": "array", "minItems": 1, "maxItems": 10, "items": _OP_SCHEMA,
        },
        "evidence": {
            "type": "array", "maxItems": MAX_EVIDENCE,
            "items": {"type": "string", "maxLength": 120},
        },
        "rationale": {"type": "string", "maxLength": 1500},
    },
}


class DiagnosisRefused(ValueError):
    """A diagnosis could not be produced; `code` is stable and testable."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code
        self.detail = detail

    def to_dict(self) -> dict[str, str]:
        return {"code": self.code, "detail": self.detail}


@dataclass(frozen=True)
class Diagnosis:
    """One named capability gap and the change that would close it.

    `capability` is evidence about WHAT is being tried (DGM's evolved features
    were tools, workflows and context management). It is never authority.
    """

    problemStatement: str
    targetPath: str
    capability: str
    ops: tuple[dict[str, Any], ...]
    rationale: str = ""
    evidence: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "problemStatement": self.problemStatement,
            "targetPath": self.targetPath,
            "capability": self.capability,
            "ops": [dict(op) for op in self.ops],
            "rationale": self.rationale,
            "evidence": list(self.evidence),
        }

    def to_candidate(self, base: Optional[Mapping[str, Any]] = None) -> dict[str, Any]:
        """The mapping the existing proposer validates. Deterministic ids."""
        merged: dict[str, Any] = dict(base or {})
        merged.update({
            "problemStatement": self.problemStatement,
            "targetPath": self.targetPath,
            "proposedOps": [dict(op) for op in self.ops],
            "sourceCategory": str(merged.get("sourceCategory") or "diagnosis"),
        })
        merged.setdefault("id", "diag")
        merged.setdefault("signature", "diagnosis:" + self._signature())
        merged.setdefault("observedCount", 1)
        return merged

    def _signature(self) -> str:
        """A stable identity for this diagnosis (capability + target + problem)."""
        import hashlib  # noqa: PLC0415 - only needed when an id is built

        raw = f"{self.capability}|{self.targetPath}|{self.problemStatement.strip().lower()}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _clip(value: Any, limit: int) -> str:
    if isinstance(value, Mapping):
        value = (
            value.get("summary") or value.get("message")
            or value.get("reason") or value.get("detail") or ""
        )
    text = " ".join(str(value or "").split())
    return text[:limit]


def build_context(
    failures: Sequence[Any],
    *,
    codebase_map: Optional[Sequence[Any]] = None,
    tools: Optional[Sequence[Any]] = None,
) -> dict[str, Any]:
    """A bounded, deterministic view of what failed and what code exists.

    `failures` items may be mappings (`taskId`, `category`, `detail`/`summary`)
    or strings. Evidence ids are assigned in input order so the model can cite
    them; nothing is invented when a field is missing.
    """
    evidence: list[dict[str, str]] = []
    for index, item in enumerate(list(failures or [])[:MAX_EVIDENCE], start=1):
        if isinstance(item, Mapping):
            detail = item.get("detail") or item.get("summary") or item.get("output")
            evidence.append({
                "id": f"F{index}",
                "task": _clip(item.get("taskId") or item.get("task") or "", 120),
                "category": _clip(item.get("category") or "", 80),
                "detail": _clip(detail, MAX_DETAIL_CHARS),
            })
        else:
            evidence.append({
                "id": f"F{index}", "task": "", "category": "",
                "detail": _clip(item, MAX_DETAIL_CHARS),
            })

    code_map: list[dict[str, str]] = []
    for item in list(codebase_map or [])[:MAX_MAP_ENTRIES]:
        if isinstance(item, Mapping):
            code_map.append({
                "path": _clip(item.get("path"), 200),
                "responsibility": _clip(
                    item.get("responsibility") or item.get("summary"), 200,
                ),
                "tests": _clip(item.get("tests"), 200),
            })
        else:
            code_map.append({"path": _clip(item, 200), "responsibility": "", "tests": ""})

    tool_names = [_clip(tool, 80) for tool in list(tools or [])[:MAX_TOOLS]]
    return {"evidence": evidence, "codebaseMap": code_map, "tools": tool_names}


def build_prompt(context: Mapping[str, Any]) -> str:
    """The diagnosis prompt: ONE capability, general to any repo, bounded JSON."""
    import json  # noqa: PLC0415 - only needed when a prompt is built

    payload = {
        "failedEvaluations": list(context.get("evidence") or [])[:MAX_EVIDENCE],
        "codebaseMap": list(context.get("codebaseMap") or [])[:MAX_MAP_ENTRIES],
        "availableTools": list(context.get("tools") or [])[:MAX_TOOLS],
    }
    return (
        "You diagnose ONE missing capability in the Eclipse harness.\n"
        "Read the failed evaluations. Name the single capability whose absence "
        "causes them: a new tool, a workflow change, a context-management "
        "change, a prompt change, a guardrail or a memory change.\n"
        "The improvement must generalise to ANY repository or finance task, "
        "never be specific to one failing task, prompt or dataset.\n"
        "Return STRICT JSON only, no prose and no code fences, with this shape:\n"
        '{"problemStatement":"...","targetPath":"relative/path","capability":'
        '"tool"|"workflow"|"context"|"prompt"|"guardrail"|"memory"|"other",'
        '"ops":[{"op":"create"|"replace"|"delete"|"move"|"overwrite",'
        '"path":"relative/path","reason":"...","content?":"...","old?":"...",'
        '"new?":"...","fromPath?":"..."}],"evidence":["F1"],"rationale":"..."}\n'
        "Rules: every path is relative and inside the workspace; never target "
        "tests, the evaluator, telemetry, policy, approvals, datasets, .env or "
        "jdds.db; do not claim a score, a test result or an approval; cite at "
        "least one evidence id that supports the diagnosis. If the evidence "
        "does not identify a capability, return a `domain`-sized minimal change "
        "instead of inventing one.\n\n"
        f"Evidence:\n{json.dumps(payload, indent=2, sort_keys=True, default=str)}"
    )


def parse_diagnosis(text: str) -> Diagnosis:
    """Validate model text into a Diagnosis. Any malformed field is a refusal."""
    parsed = StructuredOutputManager().parse_and_validate(text, DIAGNOSIS_SCHEMA)
    if not parsed.ok:
        raise DiagnosisRefused(
            DIAGNOSIS_INVALID,
            parsed.validation_error or "the model did not return the required JSON",
        )
    value = parsed.value if isinstance(parsed.value, Mapping) else {}
    target = str(value.get("targetPath") or "").strip()
    raw_ops = value.get("ops")
    if not isinstance(raw_ops, list) or not raw_ops:
        raise DiagnosisRefused(DIAGNOSIS_INVALID, "the diagnosis proposed no operations")
    ops = tuple(dict(op) for op in raw_ops if isinstance(op, Mapping))
    if len(ops) != len(raw_ops):
        raise DiagnosisRefused(DIAGNOSIS_INVALID, "every operation must be an object")

    try:
        assert_landable_target(target)
        for op in ops:
            for key in ("path", "fromPath"):
                if op.get(key):
                    assert_landable_target(str(op[key]))
    except RSLTargetError as exc:
        raise DiagnosisRefused(
            DIAGNOSIS_FROZEN_TARGET, exc.detail or exc.code,
        ) from exc
    try:
        assert_evidence_integrity(ops)
    except EvidenceIntegrityError as exc:
        raise DiagnosisRefused(exc.code, exc.detail or exc.code) from exc

    capability = str(value.get("capability") or "other")
    if capability not in CAPABILITIES:
        raise DiagnosisRefused(DIAGNOSIS_INVALID, "unknown capability")
    return Diagnosis(
        problemStatement=str(value.get("problemStatement") or ""),
        targetPath=target,
        capability=capability,
        ops=ops,
        rationale=str(value.get("rationale") or ""),
        evidence=tuple(str(item)[:120] for item in (value.get("evidence") or [])),
    )


async def diagnose(
    *,
    failures: Sequence[Any],
    codebase_map: Optional[Sequence[Any]] = None,
    tools: Optional[Sequence[Any]] = None,
    settings: Any = None,
    invoke: Any = None,
) -> Diagnosis:
    """Produce ONE inert diagnosis from recorded failures.

    `invoke` is the test seam (prompt -> text or awaitable). In production the
    runtime-wide model is used. No failures is a refusal: a diagnosis without
    evidence is a guess presented as a finding.
    """
    context = build_context(failures, codebase_map=codebase_map, tools=tools)
    if not context["evidence"]:
        raise DiagnosisRefused(
            DIAGNOSIS_NO_EVIDENCE, "there is no failed evaluation to diagnose",
        )
    prompt = build_prompt(context)
    try:
        if invoke is not None:
            raw = invoke(prompt)
            if hasattr(raw, "__await__"):
                raw = await raw
            text = raw if isinstance(raw, str) else str(getattr(raw, "content", raw))
        else:
            text = await invoke_model(prompt, settings or model_settings_from_env())
    except DiagnosisRefused:
        raise
    except Exception as exc:  # noqa: BLE001 - provider failure is a refusal
        raise DiagnosisRefused(
            DIAGNOSIS_UNAVAILABLE, f"{type(exc).__name__}: {exc}"[:500],
        ) from exc
    return parse_diagnosis(text)


__all__ = [
    "CAPABILITIES",
    "DIAGNOSIS_INVALID",
    "DIAGNOSIS_NO_EVIDENCE",
    "DIAGNOSIS_SCHEMA",
    "DIAGNOSIS_UNAVAILABLE",
    "DIAGNOSIS_FROZEN_TARGET",
    "Diagnosis",
    "DiagnosisRefused",
    "build_context",
    "build_prompt",
    "diagnose",
    "parse_diagnosis",
]
