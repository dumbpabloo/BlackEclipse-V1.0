"""Editable harness component tree: read, autotrigger, validate, diff, diversity.

Inspired by `google-research/harness2` (`core/tree.py`), adapted to Black
Eclipse's Python runtime and verdict-leak invariants.

Everything that varies across a harness surface is data on :class:`SurfaceSpec`
(always-on files, character cap, skill/subagent/script/hook paths). Validation
runs deterministically before any rollout so malformed skills, uncompiled
scripts, broken script references, invalid hook JSON, oversized always-on text,
or leaked grader verdicts are rejected up front with actionable prose suitable
for retry feedback.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Mapping

from ..evaluation.verdict_guard import (
    VERDICT_MARKERS,
    VerdictLeakError,
    assert_text_has_no_verdict_leaks,
)

Tree = dict[str, str]

_NAME = r"[a-z0-9][a-z0-9_\-]*"

DEFAULT_HOOK_EVENTS: frozenset[str] = frozenset({
    "PreToolUse",
    "PostToolUse",
    "SessionStart",
    "Stop",
})


@dataclass(frozen=True)
class SurfaceSpec:
    """Declarative schema for one editable harness component tree."""

    name: str
    always_on: tuple[str, ...]
    always_on_max: int
    always_on_cap_reason: str
    skill_dir: str = "skills"
    skill_name_rule: str = "must_match"
    trigger_hint: str = "Add a trigger line naming `{name}` in always-on text."
    autotrigger_file: str = "systemprompt.md"
    trigger_line: str = "When {desc}, load the `{name}` skill."
    subagent_requires_mode: bool = True
    plugin_dir: str | None = None
    hooks_file: str | None = "hooks.json"
    hook_events: frozenset[str] = DEFAULT_HOOK_EVENTS
    compile_skill_scripts: bool = True
    reject_empty_always_on: bool = False
    reserved_scripts: frozenset[str] = frozenset()


DEFAULT_ECLIPSE_SURFACE = SurfaceSpec(
    name="eclipse",
    always_on=(
        "systemprompt.md",
        "guardrails.md",
        "tool_guidance.md",
    ),
    always_on_max=16_000,
    always_on_cap_reason=(
        "always-on prose competes with output budget on every turn; move "
        "situation-specific procedures to an on-demand skill or script"
    ),
    skill_dir="skills",
    skill_name_rule="must_match",
    trigger_hint="Add `When <situation>, load the `{name}` skill.` to `systemprompt.md`.",
    autotrigger_file="systemprompt.md",
    trigger_line="When {desc}, load the `{name}` skill.",
    subagent_requires_mode=True,
    plugin_dir=None,
    hooks_file="hooks.json",
    hook_events=DEFAULT_HOOK_EVENTS,
    compile_skill_scripts=True,
    reject_empty_always_on=False,
)


@lru_cache(maxsize=16)
def _patterns(
    surface_name: str,
    skill_dir: str,
    plugin_dir: str | None,
) -> dict[str, re.Pattern[str]]:
    del surface_name
    sd = re.escape(skill_dir)
    out: dict[str, re.Pattern[str]] = {
        "skill": re.compile(rf"{sd}/({_NAME})/SKILL\.md"),
        "skill_script": re.compile(rf"{sd}/{_NAME}/scripts/[A-Za-z0-9_.\-]+"),
        "subagent": re.compile(rf"sub_agents/({_NAME})/AGENT\.md"),
        "script": re.compile(r"scripts/[a-z0-9_][a-z0-9_]*\.py"),
        "script_ref": re.compile(
            rf"(?:python3?\s+)((?:{sd}/[\w\-]+/)?scripts/[\w.\-]+\.py)"
        ),
    }
    if plugin_dir is not None:
        out["plugin"] = re.compile(rf"{re.escape(plugin_dir)}/({_NAME})\.(?:py|ts)")
    return out


def _rx(surface: SurfaceSpec) -> dict[str, re.Pattern[str]]:
    return _patterns(surface.name, surface.skill_dir, surface.plugin_dir)


def normalize_rel(rel: str) -> str:
    """Normalise a relative harness path, rejecting absolute or escaping paths."""
    cleaned = str(rel).strip().replace("\\", "/")
    if cleaned.startswith("/") or ".." in cleaned.split("/"):
        raise ValueError(f"path escapes the harness: {rel!r}")
    if len(cleaned) >= 2 and cleaned[1] == ":" and cleaned[0].isalpha():
        raise ValueError(f"path escapes the harness: {rel!r}")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.strip("/")


def is_allowed(surface: SurfaceSpec, rel: str) -> bool:
    """Whether ``rel`` is on ``surface``'s editable allowlist. Never raises."""
    try:
        norm = normalize_rel(rel)
    except ValueError:
        return False
    if not norm:
        return False
    if norm in surface.always_on:
        return True
    if surface.hooks_file is not None and norm == surface.hooks_file:
        return True
    rx = _rx(surface)
    if (
        rx["skill"].fullmatch(norm)
        or rx["skill_script"].fullmatch(norm)
        or rx["subagent"].fullmatch(norm)
        or rx["script"].fullmatch(norm)
    ):
        return True
    return "plugin" in rx and bool(rx["plugin"].fullmatch(norm))


def skill_names(surface: SurfaceSpec, tree: Mapping[str, str]) -> list[str]:
    rx = _rx(surface)["skill"]
    return sorted({m.group(1) for rel in tree if (m := rx.fullmatch(rel))})


def subagent_names(surface: SurfaceSpec, tree: Mapping[str, str]) -> list[str]:
    rx = _rx(surface)["subagent"]
    return sorted({m.group(1) for rel in tree if (m := rx.fullmatch(rel))})


def always_on_text(surface: SurfaceSpec, tree: Mapping[str, str]) -> str:
    return "\n\n".join(str(tree.get(path, "")) for path in surface.always_on)


def read_tree(
    surface: SurfaceSpec,
    directory: Path | str,
    *,
    rejected: list[str] | None = None,
) -> Tree:
    """Read every editable file under ``directory``; collect off-surface paths if asked."""
    root = Path(directory)
    out: Tree = {}
    if not root.is_dir():
        return out
    for path in sorted(root.rglob("*")):
        if not path.is_file() or "__pycache__" in path.parts or path.suffix == ".pyc":
            continue
        rel = path.relative_to(root).as_posix()
        if not is_allowed(surface, rel):
            if rejected is not None:
                rejected.append(rel)
            continue
        out[rel] = path.read_text(encoding="utf-8", errors="replace")
    return out


def write_tree(surface: SurfaceSpec, tree: Mapping[str, str], dest: Path | str) -> Path:
    """Materialise ``tree`` into ``dest``, replacing previously-written editable files."""
    root = Path(dest)
    root.mkdir(parents=True, exist_ok=True)
    for path in sorted(root.rglob("*"), reverse=True):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if is_allowed(surface, rel):
            path.unlink()
    for rel, content in tree.items():
        norm = normalize_rel(rel)
        target = root / norm
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(content), encoding="utf-8")
    return root


def autotrigger(
    surface: SurfaceSpec,
    tree: Tree,
    *,
    always_on_max: int | None = None,
) -> list[str]:
    """Ensure every skill has a trigger line in always-on text; return repaired names.

    A trigger line that would exceed ``always_on_max`` is skipped so autotrigger
    never causes a cap violation on its own.
    """
    cap = surface.always_on_max if always_on_max is None else int(always_on_max)
    body = always_on_text(surface, tree)
    repaired: list[str] = []
    for name in skill_names(surface, tree):
        if name in body:
            continue
        fm = tree.get(f"{surface.skill_dir}/{name}/SKILL.md", "")[:600]
        match = re.search(r"^description:\s*(.+)$", fm, re.M)
        desc = (
            match.group(1).strip().rstrip(".")
            if match
            else f"the {name} workflow applies"
        )
        line = surface.trigger_line.format(name=name, desc=desc)
        cur = tree.get(surface.autotrigger_file, "")
        if len(body) + len(line) + 2 > cap:
            continue
        tree[surface.autotrigger_file] = (
            f"{cur.rstrip()}\n{line}" if cur.strip() else line
        )
        body = always_on_text(surface, tree)
        repaired.append(name)
    return repaired


def _check_hooks(surface: SurfaceSpec, src: str, errs: list[str]) -> None:
    hf = surface.hooks_file
    try:
        doc = json.loads(src)
    except json.JSONDecodeError as exc:
        errs.append(f"{hf} is not valid JSON: {exc}")
        return
    hooks = doc.get("hooks") if isinstance(doc, dict) else None
    if not isinstance(hooks, dict) or not hooks:
        errs.append(f'{hf} needs a top-level {{"hooks": {{"<Event>": [...]}}}} object')
        return
    for event, entries in hooks.items():
        if event not in surface.hook_events:
            errs.append(
                f"{hf}: unknown event {event!r}; expected one of "
                f"{', '.join(sorted(surface.hook_events))}"
            )
            continue
        if not isinstance(entries, list):
            errs.append(f"{hf}: {event} must map to a list of matcher entries")
            continue
        for idx, entry in enumerate(entries):
            if not isinstance(entry, dict) or not isinstance(entry.get("hooks"), list):
                errs.append(f"{hf}: {event}[{idx}] needs a `hooks` list")
                continue
            for hook in entry["hooks"]:
                if not isinstance(hook, dict) or hook.get("type") != "command":
                    errs.append(
                        f'{hf}: {event}[{idx}] hook type must be "command"'
                    )
                elif not str(hook.get("command", "")).strip():
                    errs.append(f"{hf}: {event}[{idx}] has an empty `command`")


def _check_py_compiles(rel: str, src: str, errs: list[str]) -> None:
    try:
        compile(src, rel, "exec")
    except (SyntaxError, ValueError) as exc:
        detail = (
            f"{type(exc).__name__}: {exc.msg} (line {exc.lineno})"
            if isinstance(exc, SyntaxError)
            else f"{type(exc).__name__}: {exc}"
        )
        errs.append(f"{rel} does not compile: {detail[:160]}")


def _check_skills(
    surface: SurfaceSpec,
    tree: Mapping[str, str],
    body: str,
    errs: list[str],
) -> list[str]:
    skills = skill_names(surface, tree)
    for name in skills:
        fm = tree[f"{surface.skill_dir}/{name}/SKILL.md"][:600]
        if not re.search(r"^description:\s*\S", fm, re.M):
            errs.append(
                f"{surface.skill_dir}/{name}/SKILL.md needs a `description:` in "
                "its frontmatter or the skill is dropped silently at load"
            )
        m_name = re.search(r"^name:\s*(\S+)\s*$", fm, re.M)
        if surface.skill_name_rule == "must_match":
            if not (m_name and m_name.group(1) == name):
                errs.append(
                    f"{surface.skill_dir}/{name}/SKILL.md needs frontmatter "
                    f"`name: {name}` matching its directory"
                )
        elif m_name and m_name.group(1) != name:
            errs.append(
                f"{surface.skill_dir}/{name}/SKILL.md frontmatter `name: "
                f"{m_name.group(1)}` mismatches directory `{name}`"
            )
        if name not in body:
            errs.append(
                f"skill '{name}' is never named in always-on text, so the agent "
                "will not know to invoke it. "
                + surface.trigger_hint.format(name=name)
            )
    return skills


def _check_subagents(
    surface: SurfaceSpec,
    tree: Mapping[str, str],
    allow_subagents: bool,
    errs: list[str],
) -> list[str]:
    subs = subagent_names(surface, tree)
    if subs and not allow_subagents:
        errs.append(f"sub_agents are not enabled on this surface: {subs}")
    for name in subs:
        fm = tree[f"sub_agents/{name}/AGENT.md"][:600]
        if surface.subagent_requires_mode and not re.search(
            r"^mode:\s*subagent\s*$", fm, re.M
        ):
            errs.append(f"sub_agents/{name}/AGENT.md needs frontmatter `mode: subagent`")
        if not re.search(r"^description:\s*\S", fm, re.M):
            errs.append(f"sub_agents/{name}/AGENT.md needs a `description:`")
    return subs


def _check_script_refs(
    surface: SurfaceSpec,
    tree: Mapping[str, str],
    rx: Mapping[str, re.Pattern[str]],
    reserved: frozenset[str] | set[str],
    errs: list[str],
) -> None:
    have = {
        rel
        for rel in tree
        if rx["script"].fullmatch(rel) or rx["skill_script"].fullmatch(rel)
    }
    for rel, src in tree.items():
        if not (rx["skill"].fullmatch(rel) or rel in surface.always_on):
            continue
        for ref in rx["script_ref"].findall(src):
            if ref.rsplit("/", 1)[-1] in reserved:
                continue
            if ref not in have:
                errs.append(
                    f"{rel} invokes `{ref}` but that file is not in the harness"
                )


def assert_tree_has_no_verdict_leaks(
    tree: Mapping[str, str],
    *,
    markers: tuple[str, ...] = VERDICT_MARKERS,
) -> None:
    """Reject any harness tree whose filenames or text carry evaluation verdicts."""
    for rel in sorted(tree):
        assert_text_has_no_verdict_leaks(
            rel, label=f"harness path {rel!r}", markers=markers
        )
        assert_text_has_no_verdict_leaks(
            str(tree[rel]), label=f"harness file {rel!r}", markers=markers
        )


def validate_tree(
    surface: SurfaceSpec,
    tree: Mapping[str, str],
    *,
    allow_subagents: bool = True,
    always_on_max: int | None = None,
    reserved_scripts: frozenset[str] | set[str] | None = None,
    check_verdict_leaks: bool = True,
) -> dict[str, int]:
    """Validate ``tree`` against ``surface``; raise ValueError with all issues."""
    errs: list[str] = []
    rx = _rx(surface)
    cap = surface.always_on_max if always_on_max is None else int(always_on_max)
    body = always_on_text(surface, tree)

    for rel in sorted(tree):
        if not is_allowed(surface, rel):
            errs.append(f"{rel!r} is off the editable surface")

    if len(body) > cap:
        errs.append(
            f"always-on content is {len(body)} chars, over the {cap} cap; "
            f"{surface.always_on_cap_reason}"
        )
    if surface.reject_empty_always_on and not body.strip():
        errs.append(
            f"{surface.always_on[0]} is empty — always-on guidance must not be empty"
        )

    skills = _check_skills(surface, tree, body, errs)
    subs = _check_subagents(surface, tree, allow_subagents, errs)

    for rel, src in tree.items():
        if rx["script"].fullmatch(rel) or (
            surface.compile_skill_scripts
            and rx["skill_script"].fullmatch(rel)
            and rel.endswith(".py")
        ):
            _check_py_compiles(rel, src, errs)

    if surface.hooks_file is not None and surface.hooks_file in tree:
        _check_hooks(surface, tree[surface.hooks_file], errs)

    reserved = (
        surface.reserved_scripts
        if reserved_scripts is None
        else (set(surface.reserved_scripts) | set(reserved_scripts))
    )
    _check_script_refs(surface, tree, rx, reserved, errs)

    if check_verdict_leaks:
        try:
            assert_tree_has_no_verdict_leaks(tree)
        except VerdictLeakError as exc:
            errs.append(str(exc))

    if errs:
        raise ValueError(" | ".join(errs))

    census: dict[str, int] = {
        "always_on_chars": len(body),
        "n_files": len(tree),
        "skills": len(skills),
        "sub_agents": len(subs),
        "scripts": sum(1 for rel in tree if rx["script"].fullmatch(rel)),
    }
    if surface.plugin_dir is not None:
        census["plugins"] = sum(1 for rel in tree if rx["plugin"].fullmatch(rel))
    if surface.hooks_file is not None:
        census["hooks"] = 1 if surface.hooks_file in tree else 0
    return census


def diff_summary(
    surface: SurfaceSpec,
    before: Mapping[str, str],
    after: Mapping[str, str],
) -> dict[str, object]:
    """Summarize added, removed, and modified files plus always-on char delta."""
    added = sorted(set(after) - set(before))
    removed = sorted(set(before) - set(after))
    modified = sorted(
        rel for rel in set(before) & set(after) if before[rel] != after[rel]
    )
    return {
        "added": added,
        "removed": removed,
        "modified": modified,
        "always_on_char_delta": (
            len(always_on_text(surface, after)) - len(always_on_text(surface, before))
        ),
    }


def tree_diversity(trees: Mapping[str, Mapping[str, str]]) -> dict[str, object]:
    """Pairwise line-Jaccard across candidate trees to detect silent collapse."""
    names = sorted(trees)
    if len(names) < 2:
        return {"n": len(names), "n_distinct": len(names), "mean_line_jaccard": 1.0}

    def _lines(tree: Mapping[str, str]) -> set[str]:
        return {
            f"{rel}:{line}"
            for rel, content in tree.items()
            for line in str(content).splitlines()
            if line.strip()
        }

    sets = {name: _lines(trees[name]) for name in names}
    sims: list[float] = []
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            union = sets[a] | sets[b]
            sims.append(len(sets[a] & sets[b]) / len(union) if union else 1.0)
    distinct = len({tuple(sorted((k, str(v)) for k, v in t.items())) for t in trees.values()})
    return {
        "n": len(names),
        "n_distinct": distinct,
        "mean_line_jaccard": round(sum(sims) / len(sims), 4),
    }


__all__ = [
    "DEFAULT_ECLIPSE_SURFACE",
    "DEFAULT_HOOK_EVENTS",
    "SurfaceSpec",
    "Tree",
    "always_on_text",
    "assert_tree_has_no_verdict_leaks",
    "autotrigger",
    "diff_summary",
    "is_allowed",
    "normalize_rel",
    "read_tree",
    "skill_names",
    "subagent_names",
    "tree_diversity",
    "validate_tree",
    "write_tree",
]
