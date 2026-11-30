"""W27: backup/restore drill for the always-on host."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from harness.host.backup import (
    MANIFEST,
    BackupError,
    create_backup,
    restore_backup,
    verify_backup,
)


def _db(path: Path, rows: int = 3) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path))
    try:
        connection.execute("CREATE TABLE journal (id INTEGER PRIMARY KEY, note TEXT)")
        connection.executemany(
            "INSERT INTO journal (note) VALUES (?)", [(f"row {i}",) for i in range(rows)]
        )
        connection.commit()
    finally:
        connection.close()
    return path


def _rows(path: Path) -> int:
    connection = sqlite3.connect(str(path))
    try:
        return int(connection.execute("SELECT COUNT(*) FROM journal").fetchone()[0])
    finally:
        connection.close()


def test_create_verify_and_restore_round_trips(tmp_path):
    source = _db(tmp_path / "state" / "jdds.db", rows=4)
    out = tmp_path / "backup"
    manifest = create_backup(out, databases=[source])
    assert manifest["count"] == 1
    entry = manifest["entries"][0]
    assert entry["kind"] == "sqlite"
    assert entry["bytes"] > 0
    assert len(entry["sha256"]) == 64
    assert (out / MANIFEST).is_file()

    verified = verify_backup(out)
    assert verified["entries"][0]["source"] == str(source)

    restored_dir = tmp_path / "restored"
    result = restore_backup(out, restored_dir)
    assert result["count"] == 1
    restored = Path(result["restored"][0]["file"])
    assert restored.name == "jdds.db"
    assert _rows(restored) == 4


def test_a_tampered_file_is_refused(tmp_path):
    source = _db(tmp_path / "jdds.db")
    out = tmp_path / "backup"
    create_backup(out, databases=[source])
    target = out / "db" / "00-jdds.db"
    with open(target, "ab") as handle:
        handle.write(b"tampered")

    with pytest.raises(BackupError) as excinfo:
        verify_backup(out)
    assert excinfo.value.code == "BACKUP_CHECKSUM_MISMATCH"


def test_restore_never_overwrites_without_force(tmp_path):
    source = _db(tmp_path / "jdds.db")
    out = tmp_path / "backup"
    create_backup(out, databases=[source])
    restored_dir = tmp_path / "restored"
    first = restore_backup(out, restored_dir)
    assert first["count"] == 1

    with pytest.raises(BackupError) as excinfo:
        restore_backup(out, restored_dir)
    assert excinfo.value.code == "BACKUP_TARGET_EXISTS"

    forced = restore_backup(out, restored_dir, force=True)
    assert forced["count"] == 1


def test_a_missing_manifest_is_named(tmp_path):
    with pytest.raises(BackupError) as excinfo:
        verify_backup(tmp_path)
    assert excinfo.value.code == "BACKUP_MANIFEST_MISSING"


def test_manifest_is_json_and_lists_every_entry(tmp_path):
    one = _db(tmp_path / "one.db")
    two = _db(tmp_path / "two.db", rows=1)
    out = tmp_path / "backup"
    create_backup(out, databases=[one, two])
    manifest = json.loads((out / MANIFEST).read_text(encoding="utf-8"))
    assert manifest["version"] == 1
    assert [entry["file"] for entry in manifest["entries"]] == [
        "db/00-one.db", "db/01-two.db",
    ]
