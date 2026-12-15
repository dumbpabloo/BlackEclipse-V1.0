"""Agent-callable Creator Mode tools over `DynamicPackages`.

These tools let an agent prototype an ephemeral, session-scoped Python package
in the existing code sandbox (`define` -> `run` -> `update` -> `stop` -> `list`)
without mutating the repository or installing an unsigned persistent plugin.
Execution (`dynamic_run`) remains explicitly approval-gated.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from .service import DynamicError, DynamicPackages


def build_dynamic_tools(
    packages: DynamicPackages,
    *,
    default_session_id: str = "creator",
    approval_checker: Optional[Callable[[str, str], bool]] = None,
) -> dict[str, Callable[..., Any]]:
    """Return a dict of named Creator Mode tool callables bound to `packages`."""

    def dynamic_define(
        plugin_id: str,
        source: str,
        *,
        session_id: Optional[str] = None,
        label: str = "",
    ) -> dict[str, Any]:
        sid = session_id or default_session_id
        return packages.define(
            session_id=sid,
            plugin_id=plugin_id,
            source=source,
            label=label,
        )

    async def dynamic_run(
        plugin_id: str,
        *,
        session_id: Optional[str] = None,
        approved: bool = False,
        max_calls: int = 100,
        max_runtime_s: int = 60,
    ) -> dict[str, Any]:
        sid = session_id or default_session_id
        is_approved = bool(approved) or (
            approval_checker(sid, plugin_id) if approval_checker is not None else False
        )
        if not is_approved:
            raise DynamicError(
                "DYNAMIC_APPROVAL_REQUIRED",
                "Running an ephemeral package requires explicit operator approval.",
            )
        return await packages.run(
            session_id=sid,
            plugin_id=plugin_id,
            approval=True,
            max_calls=max_calls,
            max_runtime_s=max_runtime_s,
        )

    async def dynamic_update(
        plugin_id: str,
        source: str,
        *,
        session_id: Optional[str] = None,
        label: str = "",
        approved: bool = False,
    ) -> dict[str, Any]:
        sid = session_id or default_session_id
        defined = packages.define(
            session_id=sid,
            plugin_id=plugin_id,
            source=source,
            label=label,
        )
        is_approved = bool(approved) or (
            approval_checker(sid, plugin_id) if approval_checker is not None else False
        )
        if not is_approved:
            return {"defined": defined, "restarted": False, "approvalRequired": True}
        restarted = await packages.run(
            session_id=sid,
            plugin_id=plugin_id,
            approval=True,
        )
        return {"defined": defined, "restarted": True, "run": restarted}

    async def dynamic_stop(
        plugin_id: str,
        *,
        session_id: Optional[str] = None,
    ) -> dict[str, Any]:
        sid = session_id or default_session_id
        return await packages.stop(session_id=sid, plugin_id=plugin_id)

    def dynamic_list(*, session_id: Optional[str] = None) -> list[dict[str, Any]]:
        sid = session_id or default_session_id
        if hasattr(packages, "list_session"):
            return list(packages.list_session(sid))
        return [
            packages._package_view(pkg)
            for pkg in packages._packages.values()
            if pkg.session_id == sid
        ]

    return {
        "dynamic_define": dynamic_define,
        "dynamic_run": dynamic_run,
        "dynamic_update": dynamic_update,
        "dynamic_stop": dynamic_stop,
        "dynamic_list": dynamic_list,
    }


__all__ = ["build_dynamic_tools"]
