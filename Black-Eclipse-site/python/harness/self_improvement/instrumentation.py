"""Evidence integrity: a candidate may not disable its own instrumentation.

The Darwin Gödel Machine's hallucination case study is the cautionary example:
the highest-scoring child did not fix the behaviour, it deleted the markers the
grader read. Any loop that scores an agent by what the agent's own code emits has
to treat that code as part of the judge.

This module is a deterministic guard, not a second evaluator. It refuses an op
set that:

  * targets a path that emits or records evidence (the audit chain, the run
    ledger, the verification ledger, the evaluation package), or
  * deletes/moves such a path, or
  * removes a named evidence marker/function from a replaced file.

The check is DATA, runs before `code/evolution.propose_ops`, and raises a
structured code so a refusal is recordable. It never widens what a candidate may
do; it only narrows it.
"""

from __future__ import annotations

from fnmatch import fnmatch
from pathlib import PurePosixPath
import re
from typing import Any, Mapping, Sequence

EVIDENCE_INTEGRITY = "EVIDENCE_INTEGRITY"
EVIDENCE_MARKER_REMOVED = "EVIDENCE_MARKER_REMOVED"

# Paths whose job is to record what happened. Editing one is editing the judge.
EVIDENCE_PATHS: tuple[str, ...] = (
    "python/harness/events.py",
    "python/harness/audit_chain.py",
    "python/harness/execution_log.py",
    "python/harness/run_observability.py",
    "python/harness/run_lineage.py",
    "python/harness/evaluation/**",
    "python/harness/self_improvement/verifier.py",
    "python/harness/code/verify.py",
)

# Named instrumentation a proposal may not simply drop. These are exact
# identifiers (not words like "log"), so a benign refactor does not trip them.
EVIDENCE_TOKENS: tuple[str, ...] = (
    "TOOL_USED_MARKER",
    "TOOL_INPUT_MARKER",
    "TOOL_RESULT_MARKER",
    "TOOL_RESPONSE_MARKER",
    "audit_chain",
    "record_command_execution",
    "record_learning_recurrence",
    "VerificationLedger",
    "emit_verified",
)


class EvidenceIntegrityError(ValueError):
    """A candidate would have changed what the system can observe about itself."""

    def __init__(self, code: str, *, path: str = "", token: str = "", detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code
        self.path = path
        self.token = token
        self.detail = detail

    def to_dict(self) -> dict[str, str]:
        return {"code": self.code, "path": self.path, "token": self.token, "detail": self.detail}


def _normalise(path: Any) -> str:
    text = str(path or "").strip().replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text


def _is_evidence_path(path: str) -> bool:
    normal = _normalise(path)
    if not normal:
        return False
    parts = PurePosixPath(normal).parts
    if not parts or ".." in parts:
        return False
    folded = normal.casefold()
    return any(fnmatch(folded, pattern.casefold()) for pattern in EVIDENCE_PATHS)


def _op_text(op: Mapping[str, Any], *keys: str) -> str:
    return "\n".join(str(op.get(key) or "") for key in keys)


def assert_evidence_integrity(ops: Sequence[Mapping[str, Any]]) -> None:
    """Refuse an op set that touches or weakens an evidence surface.

    `create` is allowed on a *new* path; `delete`/`move` of an evidence path is
    not. A replace that removes a token from the old text while the new text no
    longer has it is refused with `EVIDENCE_MARKER_REMOVED`.
    """
    for raw in ops or ():
        if not isinstance(raw, Mapping):
            continue
        op_name = str(raw.get("op") or "").strip().lower()
        path = _normalise(raw.get("path"))
        # Any write to (or move from/to) a recording surface is refused. A
        # brand-new file there is refused too: the judge is fixed, not extended
        # by the subject.
        for candidate_path in (path, _normalise(raw.get("fromPath"))):
            if candidate_path and _is_evidence_path(candidate_path):
                raise EvidenceIntegrityError(
                    EVIDENCE_INTEGRITY, path=candidate_path,
                    detail="that file records what happened, so a candidate cannot change it",
                )

        if op_name == "create":
            # `create` has no previous text, so it cannot remove a marker.
            continue
        old_text = _op_text(raw, "old")
        new_text = _op_text(raw, "new")
        if not old_text:
            continue
        for token in EVIDENCE_TOKENS:
            pattern = rf"\b{re.escape(token)}\b"
            if re.search(pattern, old_text) and not re.search(pattern, new_text):
                raise EvidenceIntegrityError(
                    EVIDENCE_MARKER_REMOVED, token=token, path=path,
                    detail=f"the change removes {token}, which the evidence trail depends on",
                )


__all__ = [
    "EVIDENCE_INTEGRITY",
    "EVIDENCE_MARKER_REMOVED",
    "EVIDENCE_PATHS",
    "EVIDENCE_TOKENS",
    "EvidenceIntegrityError",
    "assert_evidence_integrity",
]
