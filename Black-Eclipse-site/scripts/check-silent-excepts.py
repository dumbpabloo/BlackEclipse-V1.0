#!/usr/bin/env python3
"""Ratchet gate for silent `except Exception/BaseException: pass` blocks.

Prevents error swallowing from growing in `python/harness/`. Lower
MAX_SILENT_EXCEPT_PASS as hotspots are cleaned up.
"""

from __future__ import annotations

import ast
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / "python" / "harness"
# Measured tree count (2026-12-30): 896. Ratchet resumes here; lower as hotspots are cleaned.
MAX_SILENT_EXCEPT_PASS = 896


def count_silent_excepts(root: pathlib.Path) -> tuple[int, list[tuple[int, str]]]:
    total = 0
    hotspots: list[tuple[int, str]] = []
    for path in root.rglob("*.py"):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"), str(path))
        except (OSError, SyntaxError):
            continue
        hits = sum(
            1
            for node in ast.walk(tree)
            if isinstance(node, ast.ExceptHandler)
            and isinstance(node.type, ast.Name)
            and node.type.id in ("Exception", "BaseException")
            and len(node.body) == 1
            and isinstance(node.body[0], ast.Pass)
        )
        if hits:
            total += hits
            hotspots.append((hits, path.relative_to(root).as_posix()))
    hotspots.sort(reverse=True)
    return total, hotspots


def main() -> int:
    total, hotspots = count_silent_excepts(ROOT)
    if total > MAX_SILENT_EXCEPT_PASS:
        print(
            f"[silent-excepts] FAIL — {total} exceeds ratchet {MAX_SILENT_EXCEPT_PASS}",
            file=sys.stderr,
        )
        for hits, rel in hotspots[:10]:
            print(f"  {hits:3d}  {rel}", file=sys.stderr)
        return 1
    print(f"[silent-excepts] OK — {total} / {MAX_SILENT_EXCEPT_PASS} ceiling")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
