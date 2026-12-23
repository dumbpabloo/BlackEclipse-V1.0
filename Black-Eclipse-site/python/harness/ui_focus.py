"""Per-run UI/workspace focus prompt block.

Presentation-only context: names the focused UI page (for the `ui_*` tools) and
the workspace view the user is looking at (tab, instrument, market, timeframe,
chart studies, selected target). It grants nothing; every value is clipped and
list-capped so a client cannot inject a large blob into the prompt. Kept out of
`graph.py` (size ratchet) and rendered into the per-run `runtime_context`
(excluded from the prompt cache key), so it never invalidates the reusable
prefix.
"""

from __future__ import annotations

from typing import Any


def ui_focus_block(context: Any) -> str:
    """Render the focused page + workspace view for one run, or "" when absent."""
    if not isinstance(context, dict):
        return ""
    ui = context.get("ui")
    if not isinstance(ui, dict):
        return ""

    def _text(key: str, limit: int = 80) -> str:
        value = ui.get(key)
        if not isinstance(value, (str, int, float)):
            return ""
        return str(value).strip()[:limit]

    lines: list[str] = []
    page = ui.get("page")
    if isinstance(page, dict):
        blueprint_id = str(page.get("blueprintId") or "").strip()[:120]
        title = str(page.get("title") or "").strip()[:120]
        path = str(page.get("path") or "").strip()[:200]
        if blueprint_id or title or path:
            label = title or path or blueprint_id
            lines.append("# Current UI page")
            lines.append(f'The user is currently working on the page "{label}".')
            if blueprint_id:
                lines.append(
                    f'Use blueprintId "{blueprint_id}" with the ui_* tools unless the user '
                    "names another page; call ui_get_current_page to read it first."
                )

    tab = _text("tab", 40)
    symbol = _text("symbol", 40).upper()
    market = _text("market", 40)
    interval = _text("interval", 24)
    target = _text("target", 120)
    indicators_raw = ui.get("indicators")
    indicators = [
        str(item).strip()[:40]
        for item in (indicators_raw if isinstance(indicators_raw, list) else [])
        if isinstance(item, (str, int, float)) and str(item).strip()
    ][:12]

    if tab or symbol or market or interval or target or indicators:
        lines.append("# Current workspace view")
        if tab:
            lines.append(f'The user is on the "{tab}" tab.')
        if symbol:
            where = f" ({market})" if market else ""
            lines.append(f"The focused instrument is {symbol}{where}.")
        if interval:
            lines.append(f"The focused chart timeframe is {interval}.")
        if indicators:
            lines.append(f"Active chart studies: {', '.join(indicators)}.")
        if target:
            lines.append(f"The selected workspace target is {target}.")
        lines.append(
            "Treat this view as context, not as a request by itself; ask or act "
            "according to the user's message and never invent values not returned by tools."
        )
    return "\n".join(lines)


__all__ = ["ui_focus_block"]
