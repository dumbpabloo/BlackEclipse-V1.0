"""Agent Plugins 1.0 bundles: import, validate and export (W17).

A plugin bundle is a directory (or an in-memory package) with:

- `plugin.json` - the SAME `PluginManifest` the runtime already enforces, so an
  unknown permission or an unknown top-level field is refused at import, never
  silently ignored;
- `mcp.json` (optional) - `{"servers": {id: {command, args, env, ...}}}` or the
  common `{"mcpServers": ...}` spelling. Servers are installed DISABLED with no
  selected tools, matching the MCP activation contract;
- `skills/<slug>/SKILL.md` (optional) - validated as text and reported, so the
  skill installer (not this module) owns activation.

The module never executes bundle code. It reads text, validates shapes, caps
size and paths, and can write the same bundle back for a lossless round-trip.
"""

from __future__ import annotations

import base64
import io
import json
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from .manifest import PluginManifest

MAX_FILES = 500
MAX_FILE_BYTES = 1024 * 1024
MAX_TOTAL_BYTES = 10 * 1024 * 1024
MAX_SKILLS = 100
_SERVER_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_SKILL_SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_MANIFEST_NAMES = ("plugin.json", "plugin.yaml", "plugin.yml")


class BundleError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class BundleMcpServer:
    id: str
    command: str = ""
    args: list[str] = field(default_factory=list)
    url: Optional[str] = None
    env: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "command": self.command,
            "args": list(self.args),
            "env": dict(self.env),
            # Import never activates: a server is inert until the operator
            # selects tools under the MCP contract.
            "enabled": False,
            "selectedTools": [],
        }
        if self.url:
            payload["url"] = self.url
        return payload


@dataclass
class PluginBundle:
    manifest: PluginManifest
    files: dict[str, str] = field(default_factory=dict)
    mcp_servers: list[BundleMcpServer] = field(default_factory=list)
    skills: list[str] = field(default_factory=list)

    def to_package(self) -> dict[str, Any]:
        """The in-memory package the plugin manager installs."""
        return {
            "manifest": self.manifest.model_dump(by_alias=True, exclude_none=True),
            "files": {rel: text for rel, text in self.files.items() if rel not in _MANIFEST_NAMES},
        }


def _read_text(path: Path) -> str:
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise BundleError("PLUGIN_BUNDLE_UNREADABLE", f"could not read {path.name}: {exc}") from exc
    if len(data) > MAX_FILE_BYTES:
        raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", f"{path.name} exceeds {MAX_FILE_BYTES} bytes")
    if b"\x00" in data[:8_192]:
        raise BundleError("PLUGIN_BUNDLE_BINARY", f"{path.name} is binary; bundles carry text files")
    return data.decode("utf-8", errors="strict")


def _validate_servers(raw: Any) -> list[BundleMcpServer]:
    servers = raw.get("servers", raw.get("mcpServers")) if isinstance(raw, dict) else None
    if servers is None:
        return []
    if not isinstance(servers, dict):
        raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", "mcp.json `servers` must be an object")
    parsed: list[BundleMcpServer] = []
    for server_id, spec in servers.items():
        clean_id = str(server_id or "").strip()
        if not _SERVER_ID.match(clean_id):
            raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", f"invalid MCP server id {server_id!r}")
        if not isinstance(spec, dict):
            raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", f"MCP server {clean_id!r} must be an object")
        command = spec.get("command")
        url = spec.get("url")
        if not isinstance(command, str):
            command = ""
        if not isinstance(url, str):
            url = None
        if not command and not url:
            raise BundleError(
                "PLUGIN_BUNDLE_MCP_INVALID",
                f"MCP server {clean_id!r} needs a command (stdio) or an https url (http)",
            )
        if url is not None and not (url.startswith("https://") or url.startswith("http://127.0.0.1") or url.startswith("http://localhost")):
            raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", f"MCP server {clean_id!r} url must be https or loopback")
        args = spec.get("args") or []
        if not isinstance(args, list) or any(not isinstance(arg, str) for arg in args):
            raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", f"MCP server {clean_id!r} args must be strings")
        env = spec.get("env") or {}
        if not isinstance(env, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in env.items()):
            raise BundleError("PLUGIN_BUNDLE_MCP_INVALID", f"MCP server {clean_id!r} env must be string pairs")
        parsed.append(BundleMcpServer(id=clean_id, command=command, args=list(args), url=url, env=dict(env)))
    return sorted(parsed, key=lambda server: server.id)


def read_bundle(path: str | Path) -> PluginBundle:
    root = Path(path)
    if not root.is_dir():
        raise BundleError("PLUGIN_BUNDLE_NOT_FOUND", f"{root} is not a bundle directory")
    manifest_path = next((root / name for name in _MANIFEST_NAMES if (root / name).is_file()), None)
    if manifest_path is None:
        raise BundleError("PLUGIN_BUNDLE_MANIFEST_MISSING", "the bundle has no plugin.json")
    try:
        manifest = PluginManifest.model_validate_json(_read_text(manifest_path))
    except BundleError:
        raise
    except Exception as exc:  # noqa: BLE001 - pydantic/validation message is the answer
        raise BundleError("PLUGIN_BUNDLE_INVALID", f"the plugin manifest is invalid: {exc}") from exc

    files: dict[str, str] = {}
    skills: list[str] = []
    total = 0
    real_root = root.resolve()
    for candidate in sorted(root.rglob("*")):
        if candidate.is_symlink():
            raise BundleError("PLUGIN_BUNDLE_PATH_UNSAFE", f"a symlink is not allowed: {candidate.name}")
        if not candidate.is_file():
            continue
        rel = candidate.relative_to(root).as_posix()
        if rel in _MANIFEST_NAMES or rel == "mcp.json":
            continue
        if len(files) >= MAX_FILES:
            raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", f"bundles carry at most {MAX_FILES} files")
        if not str(candidate.resolve()).startswith(str(real_root)):
            raise BundleError("PLUGIN_BUNDLE_PATH_UNSAFE", f"{rel} escapes the bundle")
        text = _read_text(candidate)
        total += len(text.encode("utf-8"))
        if total > MAX_TOTAL_BYTES:
            raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", "the bundle exceeds its total byte budget")
        files[rel] = text

    for rel in files:
        parts = rel.split("/")
        if len(parts) == 3 and parts[0] == "skills" and parts[2] == "SKILL.md":
            slug = parts[1]
            if not _SKILL_SLUG.match(slug):
                raise BundleError("PLUGIN_BUNDLE_SKILL_INVALID", f"invalid skill folder {slug!r}")
            skills.append(slug)
    if len(skills) > MAX_SKILLS:
        raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", f"at most {MAX_SKILLS} skills per bundle")

    mcp_path = root / "mcp.json"
    servers = _validate_servers(json.loads(_read_text(mcp_path))) if mcp_path.is_file() else []
    return PluginBundle(manifest=manifest, files=files, mcp_servers=servers, skills=sorted(skills))


def write_bundle(bundle: PluginBundle, path: str | Path) -> Path:
    root = Path(path)
    root.mkdir(parents=True, exist_ok=True)
    (root / "plugin.json").write_text(
        json.dumps(bundle.manifest.model_dump(by_alias=True, exclude_none=True), indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    if bundle.mcp_servers:
        (root / "mcp.json").write_text(
            json.dumps({"servers": {server.id: server.to_dict() for server in bundle.mcp_servers}}, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
            newline="\n",
        )
    for rel, text in bundle.files.items():
        target = root / rel
        resolved = target.resolve()
        if not str(resolved).startswith(str(root.resolve())):
            raise BundleError("PLUGIN_BUNDLE_PATH_UNSAFE", f"{rel} escapes the bundle")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8", newline="\n")
    return root


def export_bundle(
    manifest: PluginManifest,
    files: dict[str, str],
    *,
    mcp_servers: Optional[list[BundleMcpServer]] = None,
    destination: str | Path,
) -> Path:
    """Write an installed plugin back as a portable bundle."""
    bundle = PluginBundle(manifest=manifest, files=dict(files), mcp_servers=list(mcp_servers or []))
    return write_bundle(bundle, destination)


def _safe_zip_root(root: Path) -> Path:
    """A GitHub-style archive may nest the bundle in ONE top-level folder."""
    if (root / "plugin.json").is_file() or (root / "plugin.yaml").is_file():
        return root
    children = [child for child in root.iterdir() if child.is_dir()]
    if len(children) == 1:
        candidate = children[0]
        if (candidate / "plugin.json").is_file() or (candidate / "plugin.yaml").is_file():
            return candidate
    return root


def read_bundle_zip(data: bytes, *, max_bytes: int = MAX_TOTAL_BYTES) -> PluginBundle:
    """Validate a zipped Agent Plugins bundle without trusting a single member.

    Rejects zip-slip names, symlinks, an oversized archive/member, and more than
    MAX_FILES members. The archive is extracted into a temp dir and read through
    the SAME `read_bundle` validation, so a zip cannot bypass the manifest,
    permission, MCP or skill checks.
    """
    if not data:
        raise BundleError("PLUGIN_BUNDLE_EMPTY", "the zip is empty")
    if len(data) > max_bytes:
        raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", f"the zip exceeds {max_bytes} bytes")
    import zipfile
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise BundleError("PLUGIN_BUNDLE_ZIP_INVALID", f"the zip could not be opened: {exc}") from exc
    names = archive.namelist()
    if len(names) > MAX_FILES * 4:
        raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", "the archive has too many entries")
    workdir = Path(tempfile.mkdtemp(prefix="eclipse-plugin-bundle-"))
    try:
        total = 0
        for info in archive.infolist():
            name = info.filename.replace("\\", "/")
            parts = [part for part in name.split("/") if part]
            if not parts or name.startswith("/") or any(part == ".." for part in parts):
                raise BundleError("PLUGIN_BUNDLE_PATH_UNSAFE", f"unsafe zip member {info.filename!r}")
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise BundleError("PLUGIN_BUNDLE_PATH_UNSAFE", f"symlink member {info.filename!r}")
            if info.is_dir():
                continue
            if info.file_size > MAX_FILE_BYTES:
                raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", f"{info.filename} exceeds {MAX_FILE_BYTES} bytes")
            total += info.file_size
            if total > max_bytes:
                raise BundleError("PLUGIN_BUNDLE_TOO_LARGE", "the archive exceeds its total byte budget")
            target = workdir.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, open(target, "wb") as sink:
                shutil.copyfileobj(source, sink, length=64 * 1024)
        return read_bundle(_safe_zip_root(workdir))
    finally:
        archive.close()
        shutil.rmtree(workdir, ignore_errors=True)


def read_bundle_git(url: str, *, timeout_s: int = 60) -> PluginBundle:
    """Clone a public https git repository and validate it as a bundle.

    Only `https://` is accepted (no scp-style `git@`, no credentials in the URL).
    The clone is shallow, bounded by a timeout, and read through `read_bundle`.
    """
    clean = str(url or "").strip()
    if not clean.startswith("https://"):
        raise BundleError("PLUGIN_BUNDLE_GIT_INVALID", "only an https git URL is accepted")
    if "@" in clean.split("/", 3)[2]:
        raise BundleError("PLUGIN_BUNDLE_GIT_INVALID", "credentials in the URL are refused")
    git = shutil.which("git")
    if not git:
        raise BundleError("PLUGIN_BUNDLE_GIT_UNAVAILABLE", "git is not installed on this machine")
    workdir = Path(tempfile.mkdtemp(prefix="eclipse-plugin-git-"))
    target = workdir / "bundle"
    try:
        proc = subprocess.run(
            [git, "clone", "--depth", "1", "--quiet", clean, str(target)],
            capture_output=True, text=True, timeout=max(5, int(timeout_s)),
        )
        if proc.returncode != 0:
            raise BundleError(
                "PLUGIN_BUNDLE_GIT_FAILED",
                f"git clone failed: {(proc.stderr or proc.stdout or 'unknown error').strip()[:300]}",
            )
        return read_bundle(target)
    except subprocess.TimeoutExpired as exc:
        raise BundleError("PLUGIN_BUNDLE_GIT_TIMEOUT", "the git clone timed out") from exc
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def read_bundle_source(
    *,
    path: Optional[str] = None,
    zip_bytes: Optional[bytes] = None,
    zip_base64: Optional[str] = None,
    git_url: Optional[str] = None,
) -> PluginBundle:
    """One entry point for path / zip (bytes or base64) / git."""
    if path:
        return read_bundle(path)
    if zip_bytes is not None:
        return read_bundle_zip(zip_bytes)
    if zip_base64:
        try:
            data = base64.b64decode(zip_base64, validate=True)
        except Exception as exc:  # noqa: BLE001
            raise BundleError("PLUGIN_BUNDLE_ZIP_INVALID", f"zipBase64 is not valid base64: {exc}") from exc
        return read_bundle_zip(data)
    if git_url:
        return read_bundle_git(git_url)
    raise BundleError("PLUGIN_BUNDLE_SOURCE_REQUIRED", "provide a path, zipBase64, or gitUrl")


def bundle_summary(bundle: PluginBundle) -> dict[str, Any]:
    return {
        "id": bundle.manifest.id,
        "name": bundle.manifest.name,
        "version": bundle.manifest.version,
        "permissions": list(bundle.manifest.permissions),
        "fileCount": len(bundle.files),
        "skills": list(bundle.skills),
        "mcpServers": [server.id for server in bundle.mcp_servers],
    }


__all__ = [
    "BundleError",
    "BundleMcpServer",
    "PluginBundle",
    "bundle_summary",
    "export_bundle",
    "read_bundle",
    "read_bundle_git",
    "read_bundle_source",
    "read_bundle_zip",
    "write_bundle",
]
