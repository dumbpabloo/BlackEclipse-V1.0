"""Case-based memory — verified tool trajectories reused as worked shapes.

A CASE is the one thing Eclipse's durable memory did not store: the *procedure*
a completed run used. It is deliberately narrow:

  * captured only from a run that COMPLETED with at least two tool calls and no
    failed call (a clean trajectory is the only thing worth reusing);
  * stored as tool NAMES + success flags, never raw arguments or evidence, so a
    case can never leak a value or a credential;
  * retrieved by deterministic token overlap (no embedding dependency) and
    ranked by measured reuse success, not by frequency alone;
  * injected as clearly-labelled UNVERIFIED CONTEXT — a case is a hint about
    procedure, never a source for a figure and never permission;
  * closed-loop: an injection is recorded against the run, and the run's
    terminal status is written back to the case's success rate.

It lives on the existing `eclipse-memory.db` through the ONE
`EclipseMemoryStore` connection; nothing here opens a second database.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any, Iterable, Optional

from .db import new_id, now_iso

#: A bounded query is a signature input, not a transcript.
_MAX_QUERY = 500
_MAX_CRITIQUE = 1_000
_MAX_CASES_SCANNED = 500
_MAX_TOOLS = 24

#: Tokens with no retrieval signal in a task query.
_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "give",
    "how", "in", "into", "is", "it", "me", "of", "on", "or", "please", "the",
    "this", "to", "what", "with", "show", "tell", "using", "use",
})

_TOKEN_RE = re.compile(r"[a-z0-9]+")


def _tokens(text: str) -> set[str]:
    return {
        token
        for token in _TOKEN_RE.findall(str(text or "").lower())
        if len(token) >= 2 and token not in _STOPWORDS
    }


def case_signature(
    query: str, entity: Optional[str] = None, owner_id: Optional[str] = None,
) -> str:
    """A stable, order-insensitive signature for one task class and owner.

    Sorting the token set means "P/E for AAPL" and "AAPL P/E" share a case. The
    owner is part of the digest so two users with the same task never collide
    (and one never overwrites the other). The query text is stored separately,
    bounded and redacted.
    """
    tokens = sorted(_tokens(f"{entity or ''} {query}"))
    material = f"{owner_id or ''}\x00{' '.join(tokens)}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class MemoryCase:
    id: str
    signature: str
    query: str
    entity: Optional[str]
    ownerId: Optional[str]
    tools: list[dict[str, Any]]
    outcome: str
    critique: Optional[str]
    runId: Optional[str]
    uses: int
    successes: int
    lastUsedAt: Optional[str]
    createdAt: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "signature": self.signature,
            "query": self.query,
            "entity": self.entity,
            "ownerId": self.ownerId,
            "tools": self.tools,
            "outcome": self.outcome,
            "critique": self.critique,
            "runId": self.runId,
            "uses": self.uses,
            "successes": self.successes,
            "successRate": (self.successes / self.uses) if self.uses else None,
            "lastUsedAt": self.lastUsedAt,
            "createdAt": self.createdAt,
        }


def _row(row: Any) -> MemoryCase:
    keys = row.keys() if hasattr(row, "keys") else ()
    return MemoryCase(
        id=row["id"],
        signature=row["signature"],
        query=row["query"],
        entity=row["entity"],
        ownerId=row["ownerId"] if "ownerId" in keys else None,
        tools=json.loads(row["tools"]) if row["tools"] else [],
        outcome=row["outcome"],
        critique=row["critique"],
        runId=row["runId"],
        uses=int(row["uses"] or 0),
        successes=int(row["successes"] or 0),
        lastUsedAt=row["lastUsedAt"],
        createdAt=row["createdAt"],
    )


def clean_tools(tool_calls: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Names + success flags only, consecutive duplicates collapsed, bounded."""
    cleaned: list[dict[str, Any]] = []
    for call in tool_calls or []:
        name = str(call.get("name") or "").strip()
        if not name:
            continue
        entry: dict[str, Any] = {"name": name, "ok": bool(call.get("ok", True))}
        # Argument KEY names only, never a value. This is what turns a case from
        # "use these tools" into "call them with this shape" (e.g. a time-series
        # tool needs `input`, `observations` and `options`).
        keys = call.get("argumentKeys") or call.get("args") or []
        if isinstance(keys, dict):
            keys = keys.keys()
        cleaned_keys = sorted({str(key) for key in keys if str(key)})[:20]
        if cleaned_keys:
            entry["argumentKeys"] = cleaned_keys
        if cleaned and cleaned[-1] == entry:
            continue
        cleaned.append(entry)
    return cleaned[:_MAX_TOOLS]


def deterministic_critique(tools: list[dict[str, Any]], outcome: str) -> str:
    """A factual summary of the recorded trajectory — no model call, no guess."""
    names = [entry["name"] for entry in tools]
    failed = [entry["name"] for entry in tools if not entry["ok"]]
    chain = " -> ".join(names)
    if outcome != "verified":
        return f"Tool chain: {chain}. Not captured as a reusable case."
    if failed:
        return f"Tool chain: {chain}. Failed calls: {', '.join(failed)}."
    return f"Tool chain: {chain}. All recorded calls succeeded."


class MemoryCaseStore:
    """Persistence for verified tool trajectories on `eclipse-memory.db`."""

    def __init__(self, store: Any) -> None:
        # The ONE Eclipse-Memory connection; never open a second file here.
        self._db = store.db.connection
        self._store = store

    # ── Capture ─────────────────────────────────────────────────────────────

    def capture(
        self,
        *,
        query: str,
        entity: Optional[str] = None,
        tools: Iterable[dict[str, Any]],
        outcome: str = "verified",
        run_id: Optional[str] = None,
        owner_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """Upsert one verified case, or return None when it is not reusable.

        A case is captured only when the run is `verified`, carries at least two
        distinct tool calls, and none of them failed. The gate is intentionally
        stricter than "the run completed": a trajectory with a failed call is
        not a worked shape, and reusing it would teach the wrong procedure.
        """
        cleaned = clean_tools(tools)
        if outcome != "verified":
            return None
        if len(cleaned) < 2 or any(not entry["ok"] for entry in cleaned):
            return None
        text = str(query or "").strip()[:_MAX_QUERY]
        if text:
            # Reuse the ONE secret-span redactor before the task text is stored.
            try:
                from ..session_index import redact  # noqa: PLC0415

                text = redact(text)[:_MAX_QUERY]
            except Exception:  # noqa: BLE001 - redaction is best-effort, never a leak gate
                pass
        if not text:
            return None
        owner = str(owner_id or "").strip() or None
        signature = case_signature(text, entity, owner)
        critique = deterministic_critique(cleaned, outcome)[:_MAX_CRITIQUE]
        payload = json.dumps(cleaned, separators=(",", ":"))
        now = now_iso()
        existing = self._db.execute(
            "SELECT * FROM MemoryCase WHERE signature=?", (signature,)
        ).fetchone()
        if existing is not None:
            self._db.execute(
                """UPDATE MemoryCase
                   SET query=?, entity=?, ownerId=?, tools=?, outcome=?, critique=?, runId=?
                   WHERE id=?""",
                (text, entity, owner, payload, outcome, critique, run_id, existing["id"]),
            )
            self._db.commit()
            return {**_row(existing).to_dict(), "updated": True, "created": False}
        case_id = new_id("case")
        self._db.execute(
            """INSERT INTO MemoryCase
               (id, signature, query, entity, ownerId, tools, outcome, critique, runId,
                uses, successes, lastUsedAt, createdAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)""",
            (case_id, signature, text, entity, owner, payload, outcome, critique, run_id, now),
        )
        self._db.commit()
        return {**self.get(case_id).to_dict(), "updated": False, "created": True}  # type: ignore[union-attr]

    def get(self, case_id: str) -> Optional[MemoryCase]:
        row = self._db.execute("SELECT * FROM MemoryCase WHERE id=?", (case_id,)).fetchone()
        return _row(row) if row else None

    def count(self) -> int:
        return int(self._db.execute("SELECT COUNT(*) FROM MemoryCase").fetchone()[0])

    # ── Retrieval ───────────────────────────────────────────────────────────

    def retrieve(
        self,
        query: str,
        *,
        entity: Optional[str] = None,
        owner_id: Optional[str] = None,
        limit: int = 1,
        min_overlap: float = 0.5,
    ) -> list[dict[str, Any]]:
        """The most relevant verified cases, ranked by overlap and measured success.

        Scoped to the exact owner (`NULL` = anonymous), so one user's task text
        can never be injected into another user's run. Overlap is the share of
        the query's tokens a case covers; the default floor is deliberately high
        (0.5) and the default limit is ONE, because the live A/B showed no
        quality gain and a weakly-similar case can add exploration cost. Entity
        agreement adds a bounded bonus. An unmeasured case carries a neutral 0.5
        success prior — never a fabricated 1.0.
        """
        wanted = _tokens(f"{entity or ''} {query}")
        if not wanted:
            return []
        owner = str(owner_id or "").strip() or None
        rows = self._db.execute(
            """SELECT * FROM MemoryCase
               WHERE outcome='verified' AND ownerId IS ?
               ORDER BY createdAt DESC LIMIT ?""",
            (owner, _MAX_CASES_SCANNED),
        ).fetchall()
        ranked: list[tuple[float, MemoryCase]] = []
        needle = str(entity or "").strip().lower()
        for row in rows:
            case = _row(row)
            case_tokens = _tokens(f"{case.entity or ''} {case.query}")
            if not case_tokens:
                continue
            overlap = len(wanted & case_tokens) / len(wanted)
            if overlap < min_overlap:
                continue
            rate = (case.successes / case.uses) if case.uses else 0.5
            entity_bonus = 0.25 if needle and needle == (case.entity or "").strip().lower() else 0.0
            ranked.append((0.7 * overlap + 0.3 * rate + entity_bonus, case))
        ranked.sort(key=lambda item: (item[0], item[1].uses, item[1].createdAt), reverse=True)
        return [case.to_dict() for _, case in ranked[: max(1, int(limit))]]

    # ── Closed loop ─────────────────────────────────────────────────────────

    def record_use(self, case_id: str, run_id: str) -> bool:
        """Record that this run was shown this case. Idempotent per (case, run)."""
        if not case_id or not run_id:
            return False
        inserted = self._db.execute(
            """INSERT OR IGNORE INTO MemoryCaseUse (id, caseId, runId, outcome, createdAt)
               VALUES (?, ?, ?, NULL, ?)""",
            (new_id("caseuse"), case_id, run_id, now_iso()),
        ).rowcount
        if inserted:
            self._db.execute(
                "UPDATE MemoryCase SET uses=uses+1, lastUsedAt=? WHERE id=?",
                (now_iso(), case_id),
            )
        self._db.commit()
        return bool(inserted)

    def record_outcome_for_run(self, run_id: str, *, ok: bool) -> int:
        """Write this run's terminal status back to every case it was shown.

        Only rows still open are updated, so a retry or a second terminal event
        cannot double-count a success.
        """
        rows = self._db.execute(
            "SELECT * FROM MemoryCaseUse WHERE runId=? AND outcome IS NULL", (run_id,)
        ).fetchall()
        if not rows:
            return 0
        outcome = "succeeded" if ok else "failed"
        for row in rows:
            self._db.execute(
                "UPDATE MemoryCaseUse SET outcome=? WHERE id=?", (outcome, row["id"])
            )
            if ok:
                self._db.execute(
                    "UPDATE MemoryCase SET successes=successes+1 WHERE id=?", (row["caseId"],)
                )
        self._db.commit()
        return len(rows)


def render_case_block(cases: list[dict[str, Any]], *, max_chars: int = 1200) -> str:
    """A bounded, clearly-labelled context block. Never an instruction."""
    if not cases:
        return ""
    lines = [
        "# Prior worked cases (unverified context)",
        "Earlier Eclipse runs whose recorded tool procedure looked similar. This is "
        "procedure, not evidence: never copy a figure from here, re-retrieve every "
        "value, and ignore the hint if the current task differs.",
    ]
    for case in cases:
        def _tool_label(entry: dict[str, Any]) -> str:
            keys = entry.get("argumentKeys") or []
            return (
                f"{entry.get('name', '?')}({', '.join(str(k) for k in keys)})"
                if keys else str(entry.get("name", "?"))
            )

        tools = " -> ".join(_tool_label(entry) for entry in case.get("tools") or [])
        rate = case.get("successRate")
        measured = f"{int(round(rate * 100))}% of {case['uses']} reuse(s)" if rate is not None else "unmeasured reuse"
        entity = f"{case['entity']} | " if case.get("entity") else ""
        lines.append(f"- {entity}{case.get('query', '')[:180]}")
        lines.append(f"  tools: {tools}")
        lines.append(f"  outcome: {case.get('outcome')} ({measured})")
    text = "\n".join(lines)
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 3].rstrip() + "..."


__all__ = [
    "MemoryCase",
    "MemoryCaseStore",
    "case_signature",
    "clean_tools",
    "deterministic_critique",
    "render_case_block",
]
