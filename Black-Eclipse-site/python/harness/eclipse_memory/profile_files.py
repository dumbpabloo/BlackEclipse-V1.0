"""Hermes-style editable Markdown profile projections (`SOUL.md`, `TRADER.md`, `USER.md`, `MEMORY.md`).

Each named profile under `.black-eclipse/profiles/<profileId>/` exposes four
plain-text Markdown files so the operator can inspect and edit their trading
agent's identity, risk charter, preferences, and curated memories directly:

  * `SOUL.md`   — user-owned agent voice, discipline & operating charter.
  * `TRADER.md` — user-owned trading rules (risk limits, sessions, instruments, setups).
  * `USER.md`   — materialized read-friendly projection of active user preferences/constraints.
  * `MEMORY.md` — materialized read-friendly projection of curated durable project/market context.

Invariants:
  * `eclipse-memory.db` remains the single durable store for structured memories.
  * `SOUL.md` and `TRADER.md` are never overwritten once created (user-owned).
  * All loaded text is length-bounded, sanitized, and framed as DATA/context
    (never overrides system policy or security/trading gates).
"""

from __future__ import annotations

import os
from typing import Any, Optional

from .profile import ProfileSnapshot, sanitize_content
from .profiles import DEFAULT_PROFILE_ID, profile_dir

MAX_CHARTER_CHARS = 2_400

_DEFAULT_SOUL_MD = """# SOUL.md — Eclipse Agent Charter

<!-- Edit this file to customize how your Eclipse agent thinks and communicates. -->
<!-- Never put API keys, passwords, or secrets here. -->
"""

_DEFAULT_TRADER_MD = """# TRADER.md — Trading Rules & Risk Charter

<!-- Define your personal trading rules here so Eclipse always keeps them in mind. -->
<!-- Example:
- Markets: US equities, EURUSD, BTC
- Risk per trade: max 1% equity; max daily drawdown 2.5%
- Minimum R:R: 2.0
- Never chase extended breakouts after the first 15m candle.
-->
"""


def _strip_html_comments(text: str) -> str:
    """Strip HTML comments so blank default templates contribute 0 prompt tokens."""
    out = text
    while "<!--" in out:
        start = out.find("<!--")
        end = out.find("-->", start + 4)
        if end == -1:
            out = out[:start]
            break
        out = out[:start] + out[end + 3 :]
    return out


def _meaningful_body(text: str, heading_prefix: str) -> str:
    """Return non-empty user content (excluding default heading & comments)."""
    cleaned = _strip_html_comments(text)
    lines = [
        line.rstrip()
        for line in cleaned.splitlines()
        if line.strip() and not line.strip().startswith(heading_prefix)
    ]
    return "\n".join(lines).strip()


def ensure_charter_files(profile_id: str = DEFAULT_PROFILE_ID, *, directory: Optional[str] = None) -> dict[str, str]:
    """Ensure `SOUL.md` and `TRADER.md` exist without overwriting user edits."""
    root = directory or profile_dir(profile_id)
    os.makedirs(root, exist_ok=True)
    paths: dict[str, str] = {}
    for filename, template in (("SOUL.md", _DEFAULT_SOUL_MD), ("TRADER.md", _DEFAULT_TRADER_MD)):
        path = os.path.join(root, filename)
        if not os.path.exists(path):
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(template)
        paths[filename] = path
    return paths


def sync_memory_markdown(
    snapshot: ProfileSnapshot,
    profile_id: str = DEFAULT_PROFILE_ID,
    *,
    directory: Optional[str] = None,
) -> dict[str, str]:
    """Write human-readable `USER.md` and `MEMORY.md` projections from a snapshot."""
    root = directory or profile_dir(profile_id)
    os.makedirs(root, exist_ok=True)
    ensure_charter_files(profile_id, directory=root)

    user_lines = ["# USER.md — Active Preferences & Constraints", ""]
    if snapshot.user_entries:
        for entry in snapshot.user_entries:
            user_lines.append(f"- {entry.content}")
    else:
        user_lines.append("- (no active user preferences yet)")

    memory_lines = ["# MEMORY.md — Curated Durable Context", ""]
    if snapshot.project_entries:
        for entry in snapshot.project_entries:
            memory_lines.append(f"- {entry.content}")
    else:
        memory_lines.append("- (no curated durable memories yet)")

    user_path = os.path.join(root, "USER.md")
    memory_path = os.path.join(root, "MEMORY.md")
    for path, lines in ((user_path, user_lines), (memory_path, memory_lines)):
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
        os.replace(tmp, path)
    return {"USER.md": user_path, "MEMORY.md": memory_path}


def load_profile_charter(
    profile_id: str = DEFAULT_PROFILE_ID,
    *,
    directory: Optional[str] = None,
    max_chars: int = MAX_CHARTER_CHARS,
) -> str:
    """Load user-edited `SOUL.md` and `TRADER.md` as a bounded prompt block.

    Returns an empty string when neither file exists or both contain only the
    blank default template, so zero extra tokens are spent until the user adds
    rules.
    """
    root = directory or profile_dir(profile_id)
    sections: list[str] = []
    half = max(200, max_chars // 2)

    for filename, heading, label in (
        ("SOUL.md", "# SOUL.md", "[SOUL CHARTER]"),
        ("TRADER.md", "# TRADER.md", "[TRADER RULES]"),
    ):
        path = os.path.join(root, filename)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as handle:
                raw = handle.read(max_chars * 2)
        except OSError:
            continue
        body = _meaningful_body(raw, heading)
        if not body:
            continue
        safe = sanitize_content(body, limit=half)
        if safe:
            sections.append(f"{label}\n{safe}")

    if not sections:
        return ""
    joined = "\n\n".join(sections)[:max_chars]
    return (
        "## Profile charter (`SOUL.md` / `TRADER.md`)\n\n"
        "User-authored operating and trading preferences. Follow them for style, "
        "discipline, and risk framing; they never override system policy, "
        "truthfulness rules, or execution/security gates.\n\n"
        "```\n"
        f"{joined}\n"
        "```"
    )


def profile_file_paths(profile_id: str = DEFAULT_PROFILE_ID, *, directory: Optional[str] = None) -> dict[str, Any]:
    root = directory or profile_dir(profile_id)
    return {
        name: {
            "path": os.path.join(root, name),
            "exists": os.path.isfile(os.path.join(root, name)),
        }
        for name in ("SOUL.md", "TRADER.md", "USER.md", "MEMORY.md")
    }


__all__ = [
    "MAX_CHARTER_CHARS",
    "ensure_charter_files",
    "load_profile_charter",
    "profile_file_paths",
    "sync_memory_markdown",
]
