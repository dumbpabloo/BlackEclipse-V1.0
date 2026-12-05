"""Late Eclipse-Memory migrations (36–39), split out of `schema.py`.

`schema.py` is under a pinned size ratchet; these additive migrations are kept
here unchanged (same version numbers, same statements) and appended by
`schema.py`. Moving a definition does not re-run it: the migration runner keys on
the version already recorded in `SchemaMigration`.

  * 36 — skill execution evaluation columns + curator run/proposal tables.
  * 37 — preserve the authored evaluation case (`spec`).
  * 38 — case-based memory (`MemoryCase` / `MemoryCaseUse`).
  * 39 — case ownership (`MemoryCase.ownerId`).
"""

from __future__ import annotations

LATE_MIGRATIONS: list[tuple[int, list[str]]] = [
    (
        36,
        [
            "ALTER TABLE SkillEvaluation ADD COLUMN executionRunIds TEXT;",
            "ALTER TABLE SkillEvaluation ADD COLUMN executionScores TEXT;",
            "ALTER TABLE SkillEvaluation ADD COLUMN executionFingerprint TEXT;",
            "CREATE INDEX IF NOT EXISTS idx_skileval_execfp ON SkillEvaluation(skillId, version, executionFingerprint);",
            """
            CREATE TABLE IF NOT EXISTS SkillCuratorRun (
              id              TEXT PRIMARY KEY,
              startedAt       TEXT NOT NULL,
              finishedAt      TEXT,
              mode            TEXT NOT NULL,
              status          TEXT NOT NULL,
              error           TEXT,
              skillsScanned   INTEGER NOT NULL DEFAULT 0,
              groupsFound     INTEGER NOT NULL DEFAULT 0,
              proposalsCreated INTEGER NOT NULL DEFAULT 0,
              applied         INTEGER NOT NULL DEFAULT 0,
              details         TEXT
            );
            """,
            "CREATE INDEX IF NOT EXISTS idx_curatorrun_started ON SkillCuratorRun(startedAt);",
            """
            CREATE TABLE IF NOT EXISTS SkillCuratorProposal (
              id              TEXT PRIMARY KEY,
              runId           TEXT NOT NULL,
              kind            TEXT NOT NULL,
              skillIds        TEXT NOT NULL,
              baseVersion     TEXT,
              proposedDraftId TEXT,
              diff            TEXT,
              reason          TEXT,
              status          TEXT NOT NULL DEFAULT 'reported',
              createdAt       TEXT NOT NULL,
              decidedAt       TEXT,
              decidedBy       TEXT,
              decisionNotes   TEXT
            );
            """,
            "CREATE INDEX IF NOT EXISTS idx_curatorprop_run ON SkillCuratorProposal(runId);",
            "CREATE INDEX IF NOT EXISTS idx_curatorprop_status ON SkillCuratorProposal(status);",
        ],
    ),
    (
        37,
        [
            "ALTER TABLE SkillEvaluationCase ADD COLUMN spec TEXT;",
        ],
    ),
    (
        38,
        [
            """
            CREATE TABLE IF NOT EXISTS MemoryCase (
              id         TEXT PRIMARY KEY,
              signature  TEXT NOT NULL UNIQUE,
              query      TEXT NOT NULL,
              entity     TEXT,
              tools      TEXT NOT NULL,
              outcome    TEXT NOT NULL,
              critique   TEXT,
              runId      TEXT,
              uses       INTEGER NOT NULL DEFAULT 0,
              successes  INTEGER NOT NULL DEFAULT 0,
              lastUsedAt TEXT,
              createdAt  TEXT NOT NULL
            );
            """,
            "CREATE INDEX IF NOT EXISTS idx_case_entity  ON MemoryCase(entity);",
            "CREATE INDEX IF NOT EXISTS idx_case_outcome ON MemoryCase(outcome);",
            """
            CREATE TABLE IF NOT EXISTS MemoryCaseUse (
              id        TEXT PRIMARY KEY,
              caseId    TEXT NOT NULL,
              runId     TEXT NOT NULL,
              outcome   TEXT,
              createdAt TEXT NOT NULL,
              UNIQUE(caseId, runId),
              FOREIGN KEY (caseId) REFERENCES MemoryCase(id) ON DELETE CASCADE
            );
            """,
            "CREATE INDEX IF NOT EXISTS idx_caseuse_case ON MemoryCaseUse(caseId);",
            "CREATE INDEX IF NOT EXISTS idx_caseuse_run  ON MemoryCaseUse(runId);",
        ],
    ),
    (
        39,
        [
            "ALTER TABLE MemoryCase ADD COLUMN ownerId TEXT;",
            "CREATE INDEX IF NOT EXISTS idx_case_owner ON MemoryCase(ownerId);",
        ],
    ),
]

__all__ = ["LATE_MIGRATIONS"]
