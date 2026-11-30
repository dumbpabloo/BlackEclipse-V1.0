"""Install the skills carried by an Agent Plugins bundle (W17).

A bundle's `skills/<slug>/` folders are installed through the SAME pipeline as a
GitHub skill install: discover → normalize (manifest) → content-scan → staged
commit → trust-root. The difference is the decision: a plugin bundle is not the
operator approving each skill, so every imported skill lands **draft** (inert).
`activate_bundle_skill` is the explicit operator action that flips one to
`enabled`, re-baselines the trust hash and reloads the registry.

Provenance is explicit: `author = bundle:<bundle id>`, `install.json` records the
bundle id/source and the original status, and the trust note names the bundle.
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from dataclasses import dataclass
from typing import Any, Optional

from .install import (
    MAX_SKILLS_PER_INSTALL,
    _Candidate,
    _normalize_candidate,
    _scan_staged,
    discover_candidates,
    list_installed_roots,
)


class BundleSkillError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class _BundleSource:
    """The slice of `GitHubSource` the normalizer needs for provenance."""

    owner: str
    repo: str
    canonical: str


def _home(home: Optional[str]) -> str:
    if home:
        return os.path.abspath(home)
    from .install import installed_skills_home  # noqa: PLC0415

    return os.path.abspath(installed_skills_home())


def install_bundle_skills(
    store: Any,
    files: dict[str, str],
    *,
    bundle_id: str,
    source_label: str,
    home: Optional[str] = None,
    available_tools: list[str] = (),
) -> dict[str, Any]:
    """Install the bundle's `skills/<slug>/` trees as DRAFT skills.

    Returns `{installDir, installed: [{id, status}], skipped, notices}` or
    `{installed: [], skipped: []}` when the bundle carries no skills.
    """
    skills = {
        rel: text for rel, text in (files or {}).items()
        if rel.startswith("skills/") and len(rel.split("/")) >= 3
    }
    if not skills:
        return {"installDir": None, "installed": [], "skipped": [], "notices": []}

    root_home = _home(home)
    os.makedirs(root_home, exist_ok=True)
    # A direct child of the installed-skills home, like every trusted root.
    final_dir = os.path.join(root_home, f"bundle-{bundle_id}")
    staging = tempfile.mkdtemp(prefix=f"eclipse-bundle-skills-{bundle_id[:16]}-")
    notices: list[str] = []
    skipped: list[dict[str, Any]] = []
    try:
        repo = os.path.join(staging, "repo")
        for rel, text in skills.items():
            _, _, rest = rel.partition("/")
            target = os.path.join(repo, "skills", *rest.split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(text)

        candidates: list[_Candidate] = discover_candidates(repo)
        if len(candidates) > MAX_SKILLS_PER_INSTALL:
            skipped.extend(
                {"folder": candidate.name, "reason": "over the per-install skill limit"}
                for candidate in candidates[MAX_SKILLS_PER_INSTALL:]
            )
            candidates = candidates[:MAX_SKILLS_PER_INSTALL]
        if not candidates:
            return {"installDir": None, "installed": [], "skipped": skipped, "notices": notices}

        source = _BundleSource(owner="bundle", repo=str(bundle_id), canonical=source_label)
        staging_root = os.path.join(staging, "normalized")
        requested: list[tuple[str, str]] = []
        for candidate in candidates:
            skill_id, error = _normalize_candidate(
                candidate, staging_root, source, notices, status="draft",
                author=f"bundle:{bundle_id}",
            )
            if error:
                skipped.append({"folder": candidate.name, "reason": error})
                continue
            requested.append((skill_id, candidate.name))

        skills_dir = os.path.join(staging_root, ".black-eclipse", "skills")
        loadable, refused = _scan_staged(skills_dir)
        skipped.extend(refused)
        by_id = {loaded.manifest.id: loaded for loaded in loadable}
        installed_ids: list[str] = []
        for skill_id, label in requested:
            if skill_id not in by_id:
                skipped.append({"folder": label, "reason": f"{skill_id} failed validation or scanning"})
                continue
            installed_ids.append(skill_id)
        if not installed_ids:
            raise BundleSkillError(
                "BUNDLE_SKILLS_REFUSED",
                "no bundled skill survived validation: "
                + "; ".join(f"{row['folder']}: {row['reason']}" for row in skipped[:5]),
            )

        for name in list(os.listdir(skills_dir)):
            folder = os.path.join(skills_dir, name)
            if not os.path.isdir(folder):
                continue
            try:
                from .loader import load_skill_folder  # noqa: PLC0415

                staged_id = load_skill_folder(folder).manifest.id
            except Exception:  # noqa: BLE001
                staged_id = None
            if staged_id not in installed_ids:
                shutil.rmtree(folder, ignore_errors=True)

        if os.path.isdir(final_dir):
            shutil.rmtree(final_dir, ignore_errors=True)
        os.makedirs(os.path.dirname(final_dir), exist_ok=True)
        os.replace(staging_root, final_dir)
        with open(os.path.join(final_dir, "install.json"), "w", encoding="utf-8", newline="\n") as handle:
            json.dump({
                "source": f"bundle:{bundle_id}",
                "bundleId": bundle_id,
                "bundleSource": source_label,
                "skillIds": installed_ids,
                "status": "draft",
                "installedBy": "plugin_bundle",
            }, handle, indent=2, sort_keys=True)

        from .project_skills import trust_root  # noqa: PLC0415

        trust_root(store, final_dir, note=f"bundle import: {bundle_id}", actor="plugin_bundle")
        try:
            store.append_event(
                "skill.installed",
                data={"source": f"bundle:{bundle_id}", "skillIds": installed_ids, "status": "draft"},
            )
        except Exception:  # noqa: BLE001 - audit is best-effort
            pass
        return {
            "installDir": final_dir,
            "installed": [{"id": skill_id, "status": "draft"} for skill_id in installed_ids],
            "skipped": skipped,
            "notices": notices,
        }
    except BundleSkillError:
        raise
    except Exception as exc:  # noqa: BLE001 - an install failure is reported honestly
        raise BundleSkillError("BUNDLE_SKILL_INSTALL_FAILED", f"skill install failed: {exc}") from exc
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def activate_bundle_skill(
    store: Any,
    skill_id: str,
    *,
    home: Optional[str] = None,
    registry: Any = None,
) -> dict[str, Any]:
    """Flip ONE installed draft skill to `enabled`, re-trust it and reload."""
    target = str(skill_id or "").strip()
    if not target:
        raise BundleSkillError("BUNDLE_SKILL_ID_REQUIRED", "a skill id is required")
    for root in list_installed_roots(_home(home)):
        # The installed-skills root layout is `<root>/.black-eclipse/skills`.
        skills_dir = os.path.join(root, ".black-eclipse", "skills")
        if not os.path.isdir(skills_dir):
            continue
        for name in sorted(os.listdir(skills_dir)):
            folder = os.path.join(skills_dir, name)
            manifest_path = os.path.join(folder, "skill.json")
            if not os.path.isfile(manifest_path):
                continue
            try:
                with open(manifest_path, "r", encoding="utf-8") as handle:
                    raw = json.load(handle)
            except (OSError, ValueError):
                continue
            if str(raw.get("id") or "") != target:
                continue
            raw["status"] = "enabled"
            with open(manifest_path, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(raw, handle, indent=2, sort_keys=True)
            from .project_skills import trust_root  # noqa: PLC0415

            trust_root(store, root, note=f"bundle skill activated: {target}", actor="operator")
            reloaded = False
            if registry is not None:
                try:
                    registry.reload()
                    reloaded = True
                except Exception:  # noqa: BLE001 - activation still persisted
                    reloaded = False
            return {"skillId": target, "status": "enabled", "installDir": root, "reloaded": reloaded}
    raise BundleSkillError("BUNDLE_SKILL_NOT_FOUND", f"no installed skill {target!r}")


__all__ = [
    "BundleSkillError",
    "activate_bundle_skill",
    "install_bundle_skills",
]
