"""Deferred seam to `harness.graph.execute_run`.

Imported and re-exported by `harness.service` so the module-level
`service.execute_run` attribute that tests patch still exists, while importing
`harness.service` does not pull LangGraph/LangChain into the import graph.
"""

from __future__ import annotations

from typing import Any


async def execute_run(*args: Any, **kwargs: Any) -> Any:
    from .graph import execute_run as _execute_run  # noqa: PLC0415

    return await _execute_run(*args, **kwargs)


__all__ = ["execute_run"]
