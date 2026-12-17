"""Durable rows for Chart Tools on the ONE `agent-memory.db` connection."""

from __future__ import annotations

import json
from typing import Any, Optional

from ..persistence import new_id, now_iso

_SCHEMA = """
CREATE TABLE IF NOT EXISTS ChartTool (
  slug       TEXT NOT NULL,
  version    TEXT NOT NULL,
  manifest   TEXT NOT NULL,
  source     TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'tested',
  scope      TEXT NOT NULL DEFAULT 'workspace',
  createdAt  TEXT NOT NULL,
  updatedAt  TEXT NOT NULL,
  PRIMARY KEY (slug, version)
);

CREATE TABLE IF NOT EXISTS ChartToolAttachment (
  instanceId TEXT PRIMARY KEY,
  slug       TEXT NOT NULL,
  version    TEXT NOT NULL,
  placement  TEXT NOT NULL DEFAULT 'pane',
  params     TEXT NOT NULL DEFAULT '{}',
  settings   TEXT NOT NULL DEFAULT '{}',
  visible    INTEGER NOT NULL DEFAULT 1,
  createdAt  TEXT NOT NULL,
  updatedAt  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ChartState (
  id        TEXT PRIMARY KEY,
  state     TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ChartLayoutPatch (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  revision  INTEGER NOT NULL,
  patch     TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chart_tool_updated ON ChartTool(updatedAt);
CREATE INDEX IF NOT EXISTS idx_chart_attach_slug ON ChartToolAttachment(slug);
"""


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


def _loads(value: Any, fallback: Any) -> Any:
    if value in (None, ""):
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


class ChartToolStore:
    def __init__(self, store: Any) -> None:
        self._store = store
        self._db.executescript(_SCHEMA)
        self._db.commit()

    @property
    def _db(self):
        return self._store._db

    def put_tool(
        self, *, slug: str, version: str, manifest: dict[str, Any], source: Any,
        status: str, scope: str = "workspace",
    ) -> dict[str, Any]:
        now = now_iso()
        existing = self._db.execute(
            "SELECT createdAt FROM ChartTool WHERE slug=? AND version=?", (slug, version)
        ).fetchone()
        created = existing["createdAt"] if existing else now
        self._db.execute(
            """
            INSERT INTO ChartTool (slug, version, manifest, source, status, scope, createdAt, updatedAt)
            VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(slug, version) DO UPDATE SET
              manifest=excluded.manifest, source=excluded.source, status=excluded.status,
              scope=excluded.scope, updatedAt=excluded.updatedAt
            """,
            (slug, version, _json(manifest), _json(source), status, scope, created, now),
        )
        self._db.commit()
        row = self.get_tool(slug, version)
        assert row is not None
        return row

    def get_tool(self, slug: str, version: Optional[str] = None) -> Optional[dict[str, Any]]:
        if version:
            row = self._db.execute(
                "SELECT * FROM ChartTool WHERE slug=? AND version=?", (slug, version)
            ).fetchone()
        else:
            row = self._db.execute(
                "SELECT * FROM ChartTool WHERE slug=? ORDER BY updatedAt DESC, version DESC LIMIT 1",
                (slug,),
            ).fetchone()
        return self._tool_row(row) if row else None

    def list_tools(self, status: Optional[str] = None) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ChartTool ORDER BY updatedAt DESC, slug ASC"
        ).fetchall()
        latest: dict[str, dict[str, Any]] = {}
        for row in rows:
            item = self._tool_row(row)
            if item["slug"] not in latest:
                latest[item["slug"]] = item
        out = list(latest.values())
        if status:
            out = [t for t in out if t["status"] == status]
        return out

    def versions(self, slug: str) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ChartTool WHERE slug=? ORDER BY createdAt DESC, version DESC", (slug,)
        ).fetchall()
        return [self._tool_row(r) for r in rows]

    def delete_tool(self, slug: str) -> bool:
        cur = self._db.execute("DELETE FROM ChartTool WHERE slug=?", (slug,))
        self._db.execute("DELETE FROM ChartToolAttachment WHERE slug=?", (slug,))
        self._db.commit()
        return cur.rowcount > 0

    def _tool_row(self, row: Any) -> dict[str, Any]:
        return {
            "slug": row["slug"],
            "version": row["version"],
            "manifest": _loads(row["manifest"], {}),
            "source": _loads(row["source"], {}),
            "status": row["status"],
            "scope": row["scope"],
            "createdAt": row["createdAt"],
            "updatedAt": row["updatedAt"],
        }

    # -- attachments ---------------------------------------------------------

    def attach(
        self, *, slug: str, version: str, placement: str, params: dict[str, Any],
        settings: dict[str, Any], instance_id: Optional[str], visible: bool = True,
    ) -> dict[str, Any]:
        now = now_iso()
        iid = instance_id or new_id("ctool")
        existing = self._db.execute(
            "SELECT createdAt FROM ChartToolAttachment WHERE instanceId=?", (iid,)
        ).fetchone()
        created = existing["createdAt"] if existing else now
        self._db.execute(
            """
            INSERT INTO ChartToolAttachment
              (instanceId, slug, version, placement, params, settings, visible, createdAt, updatedAt)
            VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(instanceId) DO UPDATE SET
              slug=excluded.slug, version=excluded.version, placement=excluded.placement,
              params=excluded.params, settings=excluded.settings, visible=excluded.visible,
              updatedAt=excluded.updatedAt
            """,
            (iid, slug, version, placement, _json(params), _json(settings), 1 if visible else 0, created, now),
        )
        self._db.commit()
        return self.get_attachment(iid)  # type: ignore[return-value]

    def get_attachment(self, instance_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ChartToolAttachment WHERE instanceId=?", (instance_id,)
        ).fetchone()
        return self._attachment_row(row) if row else None

    def list_attachments(self) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ChartToolAttachment ORDER BY createdAt ASC, instanceId ASC"
        ).fetchall()
        return [self._attachment_row(r) for r in rows]

    def detach(self, instance_id: str) -> bool:
        cur = self._db.execute(
            "DELETE FROM ChartToolAttachment WHERE instanceId=?", (instance_id,)
        )
        self._db.commit()
        return cur.rowcount > 0

    def _attachment_row(self, row: Any) -> dict[str, Any]:
        return {
            "instanceId": row["instanceId"],
            "slug": row["slug"],
            "version": row["version"],
            "placement": row["placement"],
            "params": _loads(row["params"], {}),
            "settings": _loads(row["settings"], {}),
            "visible": bool(row["visible"]),
            "createdAt": row["createdAt"],
            "updatedAt": row["updatedAt"],
        }

    # -- published chart state ----------------------------------------------

    def set_state(self, state: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        self._db.execute(
            "INSERT INTO ChartState (id, state, updatedAt) VALUES ('current', ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET state=excluded.state, updatedAt=excluded.updatedAt",
            (_json(state), now),
        )
        self._db.commit()
        return {"state": state, "updatedAt": now}

    def get_state(self) -> Optional[dict[str, Any]]:
        row = self._db.execute("SELECT state, updatedAt FROM ChartState WHERE id='current'").fetchone()
        if not row:
            return None
        return {"state": _loads(row["state"], {}), "updatedAt": row["updatedAt"]}

    # -- pending layout patch (AI -> Charts page) ----------------------------

    def set_layout_patch(self, patch: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        row = self._db.execute("SELECT revision FROM ChartLayoutPatch WHERE id=1").fetchone()
        revision = (int(row["revision"]) + 1) if row else 1
        self._db.execute(
            "INSERT INTO ChartLayoutPatch (id, revision, patch, updatedAt) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, patch=excluded.patch, updatedAt=excluded.updatedAt",
            (revision, _json(patch), now),
        )
        self._db.commit()
        return {"revision": revision, "patch": patch, "updatedAt": now}

    def get_layout_patch(self) -> Optional[dict[str, Any]]:
        row = self._db.execute("SELECT revision, patch, updatedAt FROM ChartLayoutPatch WHERE id=1").fetchone()
        if not row:
            return None
        return {"revision": int(row["revision"]), "patch": _loads(row["patch"], {}), "updatedAt": row["updatedAt"]}

    def ack_layout_patch(self, revision: int) -> bool:
        row = self._db.execute("SELECT revision FROM ChartLayoutPatch WHERE id=1").fetchone()
        if not row or int(row["revision"]) != int(revision):
            return False
        self._db.execute("DELETE FROM ChartLayoutPatch WHERE id=1")
        self._db.commit()
        return True
