"""Per-domain experience library storing full adopted harness component trees.

Inspired by `google-research/harness2` (`core/library.py`), integrated with
Black Eclipse's `surface_tree` validator, `verdict_guard` tripwire, and
unconfounded edit-attribution gate:

    <root>/<domain>/INDEX.md
    <root>/<domain>/harnesses/<task_slug>/harness/<rel>   full adopted tree
    <root>/<domain>/harnesses/<task_slug>/EXPERIENCE.md   why + edits + lesson

Evidence, never authority: later tasks read `INDEX.md` and may copy/adapt
proven components into their own proposal, re-verifying workspace facts as
hypotheses.
"""

from __future__ import annotations

import json
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from ..evaluation.verdict_guard import assert_text_has_no_verdict_leaks
from .lessons import has_supported_edit, normalize_edit_attributions
from .surface_tree import (
    DEFAULT_ECLIPSE_SURFACE,
    SurfaceSpec,
    Tree,
    always_on_text,
    read_tree,
    validate_tree,
    write_tree,
)


def task_slug(task_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.\-]+", "__", str(task_id).strip()) or "task"


def domain_dir_name(domain: str) -> str:
    return re.sub(r"\s*[/\\]\s*", "__", str(domain).strip()) or "global"


def has_experience(experience: Mapping[str, Any] | None) -> bool:
    return isinstance(experience, Mapping) and all(
        isinstance(experience.get(key), str) and str(experience[key]).strip()
        for key in ("cue", "lesson", "evidence")
    )


def _inventory(surface: SurfaceSpec, tree: Mapping[str, str]) -> str:
    counts: dict[str, int] = {"skills": 0, "sub_agents": 0, "scripts": 0}
    skill_prefix = f"{surface.skill_dir}/"
    for rel in tree:
        if rel.startswith(skill_prefix) and rel.endswith("SKILL.md"):
            counts["skills"] += 1
        elif rel.startswith("sub_agents/"):
            counts["sub_agents"] += 1
        elif rel.startswith("scripts/"):
            counts["scripts"] += 1
        elif surface.hooks_file and rel == surface.hooks_file:
            counts["hooks"] = counts.get("hooks", 0) + 1
    always_on_len = len(always_on_text(surface, tree))
    bits = [f"{v} {k}" for k, v in counts.items() if v] or ["always-on edits only"]
    return f"{', '.join(bits)}; {always_on_len:,} always-on chars"


def _extract_field(path: Path, name: str) -> str:
    if not path.is_file():
        return ""
    prefix = f"- **{name}**:"
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith(prefix):
            return line.split(":", 1)[1].strip()
    return ""


@dataclass
class HarnessLibrary:
    """One per-domain directory of full adopted harness trees + EXPERIENCE.md."""

    root: Path | str
    domain: str
    surface: SurfaceSpec = field(default_factory=lambda: DEFAULT_ECLIPSE_SURFACE)

    @property
    def dir(self) -> Path:
        return Path(self.root) / domain_dir_name(self.domain)

    @property
    def index(self) -> Path:
        return self.dir / "INDEX.md"

    def entry_dir(self, task_id: str) -> Path:
        return self.dir / "harnesses" / task_slug(task_id)

    def exists(self) -> bool:
        return self.index.is_file()

    def context_dir(self) -> Optional[Path]:
        return self.dir if self.exists() and any(self.dir.rglob("EXPERIENCE.md")) else None

    def entries(self) -> list[str]:
        base = self.dir / "harnesses"
        return sorted(p.name for p in base.iterdir() if p.is_dir()) if base.is_dir() else []

    def tree_of(self, task_id: str) -> Tree:
        return read_tree(self.surface, self.entry_dir(task_id) / "harness")

    def forget(self, task_ids: Sequence[str]) -> None:
        removed = False
        for tid in task_ids:
            target = self.entry_dir(tid)
            if target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
                removed = True
        if removed:
            self.rebuild_index()

    def retain(self, task_ids: Sequence[str]) -> None:
        keep = {task_slug(tid) for tid in task_ids}
        self.forget([entry for entry in self.entries() if entry not in keep])

    def add(
        self,
        task_id: str,
        tree: Mapping[str, str],
        *,
        why: str = "",
        label: str = "",
        run_id: str = "",
        experience: Mapping[str, Any] | None = None,
        edit_attributions: Sequence[Mapping[str, Any]] | None = None,
    ) -> Optional[Path]:
        """Validate and store an adopted harness tree + EXPERIENCE.md; rebuild INDEX.md.

        Returns ``None`` when experience fields are incomplete or when supplied
        ``edit_attributions`` contain no unconfounded ``helped`` row. Raises
        ``ValueError`` / ``VerdictLeakError`` on invalid trees or verdict leaks.
        """
        if not has_experience(experience):
            return None

        normalised_edits: list[dict[str, Any]] | None = None
        if edit_attributions is not None:
            normalised_edits = normalize_edit_attributions(edit_attributions)
            if not has_supported_edit(normalised_edits):
                return None

        validate_tree(self.surface, tree, check_verdict_leaks=True)

        exp = dict(experience or {})
        lines = [
            f"# {task_id}",
            "",
            f"- adopted: `{label or 'adopted'}`"
            + (f"  (run `{run_id}`)" if run_id else ""),
            f"- components: {_inventory(self.surface, tree)}",
            "",
        ]
        if why.strip():
            lines += ["## Why this was chosen", why.strip(), ""]
        if normalised_edits:
            lines += ["## What each edit did"]
            for row in normalised_edits:
                lines.append(
                    f"- `{row['component']}` [{row['verdict']}]: "
                    f"{row['change'] or '(no change summary)'} — "
                    f"{row['observed'] or '(no observation)'}"
                )
            lines.append("")
        elif exp.get("edits"):
            lines += ["## What each edit did", str(exp["edits"]).strip(), ""]
        lines += ["## Transferable lesson"]
        for key in ("cue", "lesson", "evidence", "confidence"):
            if exp.get(key):
                lines.append(f"- **{key}**: {str(exp[key]).strip()}")
        lines.append("")
        experience_md = "\n".join(lines)

        assert_text_has_no_verdict_leaks(experience_md, label="EXPERIENCE.md")
        if normalised_edits is not None:
            assert_text_has_no_verdict_leaks(
                json.dumps(normalised_edits, sort_keys=True),
                label="EXPERIENCE.md edits",
            )

        dest = self.entry_dir(task_id)
        shutil.rmtree(dest / "harness", ignore_errors=True)
        (dest / "harness").mkdir(parents=True, exist_ok=True)
        write_tree(self.surface, tree, dest / "harness")
        (dest / "EXPERIENCE.md").write_text(experience_md, encoding="utf-8")
        self.rebuild_index()
        return dest

    def rebuild_index(self) -> Path:
        rows = [
            f"# Harness Library — {self.domain}",
            "",
            "Earlier adopted harnesses in this domain stored with their full "
            "component trees and evidence notes. Re-verify workspace facts as "
            "hypotheses before copying any component.",
            "",
        ]
        names = self.entries()
        if not names:
            rows.append("_(empty — no adopted harnesses in this domain yet)_")
        for name in names:
            ed = self.dir / "harnesses" / name
            cue = _extract_field(ed / "EXPERIENCE.md", "cue")
            tree = read_tree(self.surface, ed / "harness")
            rows += [
                f"## `harnesses/{name}/`",
                f"- harness: `harnesses/{name}/harness/` — {_inventory(self.surface, tree)}",
                f"- why:     `harnesses/{name}/EXPERIENCE.md`",
            ]
            if cue:
                rows.append(f"- cue:     {cue}")
            rows.append("")
        self.dir.mkdir(parents=True, exist_ok=True)
        self.index.write_text("\n".join(rows), encoding="utf-8")
        return self.index


__all__ = [
    "HarnessLibrary",
    "domain_dir_name",
    "has_experience",
    "task_slug",
]
