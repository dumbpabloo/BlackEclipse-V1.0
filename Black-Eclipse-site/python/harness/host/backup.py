"""Backup and restore for an always-on Eclipse host (W27).

The runtime's durable state is SQLite plus the artifact directory. Copying a live
database file is not a backup (a WAL write can be mid-flight), so this module
uses SQLite's online backup API and records a manifest with each file's SHA-256.

It is deliberately explicit and small:

    python -m harness.host.backup create  --out D:\\eclipse-backups\\2026-11-30
    python -m harness.host.backup verify  --from D:\\eclipse-backups\\2026-11-30
    python -m harness.host.backup restore --from ... --to D:\\restore-here --force

`restore` writes into a directory the caller names; it never overwrites a live
database in place. Moving the restored files into service is an operator step,
so a bad backup cannot silently replace a working vault.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

MANIFEST = "manifest.json"
BACKUP_VERSION = 1


class BackupError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def default_databases() -> list[Path]:
    """The databases this runtime actually owns (existing files only)."""
    paths: list[Path] = []

    def _add(candidate: Any) -> None:
        if not candidate:
            return
        path = Path(str(candidate))
        if path.exists() and path not in paths:
            paths.append(path)

    try:
        from ..persistence import default_db_path as _runtime_db  # noqa: PLC0415
        _add(_runtime_db())
    except Exception:  # noqa: BLE001 - one missing layer must not abort a backup
        pass
    try:
        from ..eclipse_memory.config import default_db_path as _memory_db  # noqa: PLC0415
        _add(_memory_db())
    except Exception:  # noqa: BLE001
        pass
    _add(os.environ.get("AGENT_MEMORY_DB_PATH"))
    _add(os.environ.get("ECLIPSE_SOURCES_DB_PATH"))
    return paths


def _copy_sqlite(source: Path, target: Path) -> None:
    """Online backup: safe while the runtime is serving."""
    target.parent.mkdir(parents=True, exist_ok=True)
    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=30)
    try:
        dest = sqlite3.connect(str(target))
        try:
            src.backup(dest)
        finally:
            dest.close()
    finally:
        src.close()


def create_backup(
    out_dir: str | Path,
    *,
    databases: Optional[list[str | Path]] = None,
    extra_files: Optional[list[str | Path]] = None,
) -> dict[str, Any]:
    """Write a verifiable backup into `out_dir` and return its manifest."""
    root = Path(out_dir)
    root.mkdir(parents=True, exist_ok=True)
    entries: list[dict[str, Any]] = []

    selected = [Path(p) for p in (databases if databases is not None else default_databases())]
    for index, source in enumerate(selected):
        if not source.exists():
            continue
        name = f"db/{index:02d}-{source.name}"
        target = root / name
        try:
            _copy_sqlite(source, target)
        except sqlite3.DatabaseError as exc:
            raise BackupError("BACKUP_NOT_SQLITE", f"{source.name} is not a readable SQLite database: {exc}") from exc
        entries.append({
            "source": str(source),
            "file": name,
            "bytes": target.stat().st_size,
            "sha256": _sha256(target),
            "kind": "sqlite",
        })

    for index, extra in enumerate(Path(p) for p in (extra_files or [])):
        if not extra.is_file():
            continue
        name = f"files/{index:02d}-{extra.name}"
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(extra, target)
        entries.append({
            "source": str(extra),
            "file": name,
            "bytes": target.stat().st_size,
            "sha256": _sha256(target),
            "kind": "file",
        })

    manifest = {
        "version": BACKUP_VERSION,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "entries": entries,
        "count": len(entries),
    }
    (root / MANIFEST).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def verify_backup(from_dir: str | Path) -> dict[str, Any]:
    """Check the manifest and every digest. Returns the manifest on success."""
    root = Path(from_dir)
    manifest_path = root / MANIFEST
    if not manifest_path.is_file():
        raise BackupError("BACKUP_MANIFEST_MISSING", f"{root} has no {MANIFEST}")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise BackupError("BACKUP_MANIFEST_INVALID", "the manifest is not valid JSON") from exc
    if int(manifest.get("version") or 0) != BACKUP_VERSION:
        raise BackupError("BACKUP_VERSION_UNSUPPORTED", "this manifest version is not supported")
    for entry in manifest.get("entries") or []:
        target = root / str(entry.get("file") or "")
        if not target.is_file():
            raise BackupError("BACKUP_FILE_MISSING", f"{entry.get('file')} is missing")
        actual = _sha256(target)
        if actual != entry.get("sha256"):
            raise BackupError(
                "BACKUP_CHECKSUM_MISMATCH",
                f"{entry.get('file')} does not match the manifest",
            )
    return manifest


def restore_backup(
    from_dir: str | Path,
    to_dir: str | Path,
    *,
    force: bool = False,
) -> dict[str, Any]:
    """Restore a verified backup into `to_dir` (never in place)."""
    manifest = verify_backup(from_dir)
    root = Path(from_dir)
    target_root = Path(to_dir)
    target_root.mkdir(parents=True, exist_ok=True)
    restored: list[dict[str, Any]] = []
    for entry in manifest.get("entries") or []:
        source = root / str(entry.get("file") or "")
        name = Path(str(entry.get("source") or source.name)).name
        if entry.get("kind") == "file":
            name = source.name.split("-", 1)[-1]
        target = target_root / name
        if target.exists() and not force:
            raise BackupError(
                "BACKUP_TARGET_EXISTS",
                f"{target} already exists; pass force to overwrite the restored copy",
            )
        shutil.copy2(source, target)
        restored.append({"file": str(target), "sha256": _sha256(target), "bytes": target.stat().st_size})
    return {"restored": restored, "count": len(restored), "from": str(root), "to": str(target_root)}


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="harness.host.backup", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    create = sub.add_parser("create")
    create.add_argument("--out", required=True)
    create.add_argument("--db", action="append", default=None)
    create.add_argument("--file", action="append", default=None)
    verify = sub.add_parser("verify")
    verify.add_argument("--from", dest="from_dir", required=True)
    restore = sub.add_parser("restore")
    restore.add_argument("--from", dest="from_dir", required=True)
    restore.add_argument("--to", dest="to_dir", required=True)
    restore.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "create":
            print(json.dumps(create_backup(args.out, databases=args.db, extra_files=args.file), indent=2))
        elif args.command == "verify":
            print(json.dumps(verify_backup(args.from_dir), indent=2))
        else:
            print(json.dumps(restore_backup(args.from_dir, args.to_dir, force=args.force), indent=2))
    except BackupError as exc:
        print(f"{exc.code}: {exc.message}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI
    raise SystemExit(main())
