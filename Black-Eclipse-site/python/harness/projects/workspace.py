"""A per-project working directory the agent can actually live in.

A project was a *scope*: a name, instruments and links to members owned by other
subsystems. This module gives it a home: one confined folder on disk with an
`agent.md` the agent maintains, shared `data/`, `notes/`, and per-run `tasks/`
folders. The Artifact Center stays the durable catalog; the workspace is the
working tree.

Three rules:

* **Confined.** Every path resolves under
  `.black-eclipse/workspaces/<projectId>/` with a realpath check. An absolute
  path, a `..`, a NUL byte or a symlink that leaves the root is
  `WORKSPACE_PATH_ESCAPE`, never a best-effort read.
* **Manifested.** Every written file gets a row in `ProjectWorkspaceFile`
  (project, relative path, sha256, size, mtime, origin run). The manifest is a
  catalog, not a second copy of the bytes.
* **Bounded.** Writes are capped per file and per project; listings and searches
  are capped; the prompt index is a short projection (default 2,000 chars), never
  the file contents.

Restart persistence is the filesystem itself plus the manifest on
`agent-memory.db`; there is no in-memory state to lose.
"""

from __future__ import annotations

import hashlib
import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

_MAX_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_PROJECT_BYTES = 200 * 1024 * 1024
MAX_FILES = 5_000
MAX_READ_CHARS = 200_000
MAX_INDEX_CHARS = 2_000
MAX_SEARCH_HITS = 50
MAX_LIST_ENTRIES = 500

_DDL = """
CREATE TABLE IF NOT EXISTS ProjectWorkspaceFile (
  projectId   TEXT NOT NULL,
  path        TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  size        INTEGER NOT NULL,
  mtime       REAL NOT NULL,
  originRunId TEXT,
  updatedAt   TEXT NOT NULL,
  PRIMARY KEY (projectId, path)
);
CREATE INDEX IF NOT EXISTS idx_project_workspace_project
  ON ProjectWorkspaceFile(projectId, updatedAt);
"""

_FOLDERS = ("data", "notes", "tasks")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_root() -> Path:
    override = os.environ.get("HARNESS_WORKSPACES_DIR")
    if override:
        return Path(override).expanduser().resolve()
    # projects/workspace.py -> projects -> harness -> python -> Black-Eclipse-site
    return Path(__file__).resolve().parents[3] / ".black-eclipse" / "workspaces"


class WorkspaceError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class WorkspaceEntry:
    path: str
    kind: str
    size: int
    mtime: float
    absolute: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "kind": self.kind,
            "size": self.size,
            "mtime": self.mtime,
            "absolute": self.absolute,
        }


class ProjectWorkspace:
    """One confined directory per project, plus its manifest."""

    def __init__(self, store: Any, root: Optional[Path] = None) -> None:
        self._store = store
        self.root = Path(root) if root is not None else default_root()
        self._ensure_schema()

    @property
    def _db(self) -> Any:
        return self._store._db

    def _ensure_schema(self) -> None:
        self._db.executescript(_DDL)
        self._db.commit()

    # -- paths ---------------------------------------------------------

    def _project_root(self, project_id: str) -> Path:
        value = str(project_id or "").strip()
        if not _MAX_ID.fullmatch(value):
            raise WorkspaceError("WORKSPACE_PROJECT_INVALID", f"invalid project id {value!r}")
        return self.root / value

    def _resolve(self, project_id: str, rel: str, *, create_parents: bool = False) -> tuple[Path, Path]:
        root = self._project_root(project_id)
        raw = str(rel or "").replace("\\", "/").strip()
        if not raw or raw.startswith("/") or re.match(r"^[A-Za-z]:", raw) or "\x00" in raw:
            raise WorkspaceError("WORKSPACE_PATH_ESCAPE", f"path {rel!r} is absolute or empty")
        parts = [part for part in raw.split("/") if part]
        if any(part in (".", "..") for part in parts):
            raise WorkspaceError("WORKSPACE_PATH_ESCAPE", f"path {rel!r} contains a traversal")
        target = root.joinpath(*parts)
        real_root = os.path.normcase(os.path.realpath(root))
        parent = target.parent
        if create_parents:
            try:
                parent.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise WorkspaceError("WORKSPACE_WRITE_FAILED", f"could not create the parent folder: {exc}") from exc
        real_target = os.path.normcase(os.path.realpath(target))
        try:
            inside = os.path.commonpath([real_root, real_target]) == real_root
        except ValueError:
            inside = False
        if not inside:
            raise WorkspaceError(
                "WORKSPACE_PATH_ESCAPE",
                f"path {rel!r} resolves outside the project workspace",
            )
        return root, target

    # -- manifest ------------------------------------------------------

    def _upsert(self, project_id: str, path: str, data: bytes, run_id: Optional[str]) -> None:
        digest = hashlib.sha256(data).hexdigest()
        self._db.execute(
            "INSERT INTO ProjectWorkspaceFile "
            "(projectId,path,sha256,size,mtime,originRunId,updatedAt) "
            "VALUES (?,?,?,?,?,?,?) "
            "ON CONFLICT(projectId,path) DO UPDATE SET "
            "sha256=excluded.sha256,size=excluded.size,mtime=excluded.mtime,"
            "originRunId=COALESCE(excluded.originRunId,ProjectWorkspaceFile.originRunId),"
            "updatedAt=excluded.updatedAt",
            (project_id, path, digest, len(data), datetime.now().timestamp(),
             run_id or None, _now()),
        )
        self._db.commit()

    def manifest(self, project_id: str, limit: int = MAX_LIST_ENTRIES) -> list[dict[str, Any]]:
        self._project_root(project_id)
        rows = self._db.execute(
            "SELECT path,sha256,size,mtime,originRunId,updatedAt "
            "FROM ProjectWorkspaceFile WHERE projectId=? "
            "ORDER BY updatedAt DESC LIMIT ?",
            (project_id, max(1, min(int(limit or MAX_LIST_ENTRIES), MAX_LIST_ENTRIES))),
        ).fetchall()
        return [dict(row) for row in rows]

    # -- lifecycle -----------------------------------------------------

    def ensure(self, project_id: str, run_id: Optional[str] = None) -> dict[str, Any]:
        root = self._project_root(project_id)
        project = self._store.get(project_id)
        if project is None:
            raise WorkspaceError("PROJECT_NOT_FOUND", f"no project {project_id!r}")
        root.mkdir(parents=True, exist_ok=True)
        for folder in _FOLDERS:
            (root / folder).mkdir(parents=True, exist_ok=True)
        agent = root / "agent.md"
        if not agent.exists():
            agent.write_text(self._agent_seed(project), encoding="utf-8")
            self._upsert(project_id, "agent.md", agent.read_bytes(), run_id)
        if run_id:
            task = root / "tasks" / str(run_id)
            task.mkdir(parents=True, exist_ok=True)
        return {
            "root": str(root),
            "agent": str(agent),
            "folders": list(_FOLDERS),
            "runTask": str(root / "tasks" / str(run_id)) if run_id else None,
        }

    def _agent_seed(self, project: Any) -> str:
        symbols = ", ".join(getattr(project, "symbols", []) or []) or "none"
        return (
            f"# {getattr(project, 'name', 'Project')}\n\n"
            f"{getattr(project, 'description', '') or 'No description yet.'}\n\n"
            f"- Instruments: {symbols}\n"
            f"- Project id: {getattr(project, 'id', '')}\n"
            f"- Created: {getattr(project, 'created_at', '')}\n\n"
            "## Working notes\n\n"
            "- Keep goals and open questions here.\n"
            "- Put shared inputs in `data/` and written notes in `notes/`.\n"
            "- Put per-run outputs in `tasks/<runId>/`.\n"
        )

    # -- reads/writes --------------------------------------------------

    def read(self, project_id: str, path: str, *, max_chars: int = MAX_READ_CHARS) -> dict[str, Any]:
        _, target = self._resolve(project_id, path)
        if not target.is_file():
            raise WorkspaceError("WORKSPACE_NOT_FOUND", f"no file {path!r} in project {project_id}")
        data = target.read_bytes()
        if b"\x00" in data[:8_192]:
            raise WorkspaceError("WORKSPACE_BINARY", f"{path!r} is a binary file")
        text = data.decode("utf-8", errors="replace")
        truncated = len(text) > max_chars
        return {
            "path": path,
            "text": text[:max_chars],
            "truncated": truncated,
            "chars": len(text),
            "bytes": len(data),
        }

    def write(
        self,
        project_id: str,
        path: str,
        text: str,
        *,
        run_id: Optional[str] = None,
        append: bool = False,
    ) -> dict[str, Any]:
        root = self._project_root(project_id)
        if self._store.get(project_id) is None:
            raise WorkspaceError("PROJECT_NOT_FOUND", f"no project {project_id!r}")
        payload = str(text or "").encode("utf-8")
        if len(payload) > MAX_FILE_BYTES:
            raise WorkspaceError("WORKSPACE_TOO_LARGE", f"{path!r} exceeds the per-file limit")
        used = sum(
            int(row["size"]) for row in self._db.execute(
                "SELECT size FROM ProjectWorkspaceFile WHERE projectId=?", (project_id,)
            ).fetchall()
        )
        if used + len(payload) > MAX_PROJECT_BYTES:
            raise WorkspaceError("WORKSPACE_TOO_LARGE", "the project workspace exceeds its byte budget")
        _, target = self._resolve(project_id, path, create_parents=True)
        if append and target.exists():
            payload = target.read_bytes() + payload
            if len(payload) > MAX_FILE_BYTES:
                raise WorkspaceError("WORKSPACE_TOO_LARGE", f"{path!r} exceeds the per-file limit")
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_bytes(payload)
        os.replace(tmp, target)
        rel = target.relative_to(root).as_posix()
        self._upsert(project_id, rel, payload, run_id)
        self._store.touch(project_id)
        return {"path": rel, "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}

    def append_note(
        self, project_id: str, name: str, text: str, *, run_id: Optional[str] = None,
    ) -> dict[str, Any]:
        slug = re.sub(r"[^A-Za-z0-9._-]+", "-", str(name or "").strip()).strip("-")[:80]
        if not slug:
            slug = "note"
        if not slug.endswith(".md"):
            slug += ".md"
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        body = f"\n\n## {stamp}\n\n{str(text or '').strip()}\n"
        return self.write(project_id, f"notes/{slug}", body, run_id=run_id, append=True)

    def list(self, project_id: str, *, prefix: str = "", limit: int = MAX_LIST_ENTRIES) -> list[WorkspaceEntry]:
        root = self._project_root(project_id)
        if self._store.get(project_id) is None:
            raise WorkspaceError("PROJECT_NOT_FOUND", f"no project {project_id!r}")
        clean_prefix = str(prefix or "").replace("\\", "/").strip("/")
        if ".." in clean_prefix.split("/"):
            raise WorkspaceError("WORKSPACE_PATH_ESCAPE", "prefix contains a traversal")
        entries: list[WorkspaceEntry] = []
        real_root = os.path.normcase(os.path.realpath(root))
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [name for name in dirnames if name != ".git"]
            for name in filenames:
                full = Path(dirpath) / name
                rel = full.relative_to(root).as_posix()
                if clean_prefix and not rel.startswith(clean_prefix.rstrip("/") + "/") and rel != clean_prefix:
                    continue
                real = os.path.normcase(os.path.realpath(full))
                if os.path.commonpath([real_root, real]) != real_root:
                    continue
                try:
                    stat = full.stat()
                except OSError:
                    continue
                entries.append(WorkspaceEntry(rel, "file", stat.st_size, stat.st_mtime, str(full)))
                if len(entries) >= limit:
                    break
            if len(entries) >= limit:
                break
        entries.sort(key=lambda item: item.path)
        return entries[:max(1, min(int(limit or MAX_LIST_ENTRIES), MAX_LIST_ENTRIES))]

    def search(self, project_id: str, query: str, *, limit: int = MAX_SEARCH_HITS) -> list[dict[str, Any]]:
        needle = str(query or "").strip()
        if not needle:
            raise WorkspaceError("WORKSPACE_QUERY_REQUIRED", "a search query is required")
        hits: list[dict[str, Any]] = []
        needle_fold = needle.casefold()
        for entry in self.list(project_id, limit=MAX_FILES):
            if entry.size > MAX_FILE_BYTES:
                continue
            try:
                data = Path(entry.absolute).read_bytes()
            except OSError:
                continue
            if b"\x00" in data[:8_192]:
                continue
            text = data.decode("utf-8", errors="replace")
            for number, line in enumerate(text.splitlines(), start=1):
                if needle_fold in line.casefold():
                    hits.append({
                        "path": entry.path,
                        "line": number,
                        "text": line.strip()[:240],
                    })
                    if len(hits) >= max(1, min(int(limit or MAX_SEARCH_HITS), MAX_SEARCH_HITS)):
                        return hits
        return hits

    # -- prompt index --------------------------------------------------

    def index(
        self, project_id: str, *, run_id: Optional[str] = None,
        max_chars: int = MAX_INDEX_CHARS,
    ) -> str:
        """A bounded projection for `runtime_context`; never file contents."""
        try:
            self.ensure(project_id, run_id=run_id)
        except WorkspaceError:
            return ""
        root = self._project_root(project_id)
        project = self._store.get(project_id)
        name = getattr(project, "name", project_id)
        try:
            agent = (root / "agent.md").read_text(encoding="utf-8", errors="replace")
        except OSError:
            agent = ""
        excerpt = " ".join(agent.split())[:700]
        entries = self.list(project_id, limit=MAX_FILES)
        recent = sorted(entries, key=lambda entry: entry.mtime)[-8:]
        lines = [
            "## Workspace",
            f"Project {name} (`{project_id}`) has a working directory at "
            f"`.black-eclipse/workspaces/{project_id}/` with `agent.md`, `data/`, `notes/` and `tasks/<runId>/`.",
            f"agent.md: {excerpt}" if excerpt else "agent.md: (empty)",
        ]
        if recent:
            lines.append("Files: " + ", ".join(entry.path for entry in recent))
        lines.append(
            "Use `project_workspace_list`/`project_workspace_read`/`project_workspace_write`/"
            "`project_workspace_search`/`project_workspace_note` to work in it."
        )
        block = "\n".join(lines)
        return block[:max_chars]


__all__ = [
    "MAX_FILE_BYTES",
    "MAX_INDEX_CHARS",
    "MAX_PROJECT_BYTES",
    "ProjectWorkspace",
    "WorkspaceEntry",
    "WorkspaceError",
    "default_root",
]
