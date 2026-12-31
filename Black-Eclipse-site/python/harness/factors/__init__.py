"""Factor & Alpha Research Lab.

A deterministic, reusable factor-research service built on the SAME NumPy core
and conventions as the statistical engine. Public surface:

  * `FACTOR_ENGINE_VERSION` — recorded in every response.
  * `FactorError`           — structured, non-fabricating error.
  * `FACTOR_TOOLS`          — the agent-tool names.
  * the `engine` functions  — the authoritative quantitative implementations.

The engine is pure NumPy + the standard library so it runs under the vendored
interpreter with no heavy scientific dependency added. Distribution tail
probabilities are reused from `harness.stats.dist`.

Exports resolve lazily so importing tool names does not load numpy at boot.
"""

from __future__ import annotations

from typing import Any

from .tool_names import FACTOR_TOOLS

__all__ = ["FACTOR_ENGINE_VERSION", "FactorError", "FACTOR_TOOLS"]


def __getattr__(name: str) -> Any:
    if name in ("FACTOR_ENGINE_VERSION", "FactorError"):
        from . import engine  # noqa: PLC0415

        value = getattr(engine, name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted({*globals(), *__all__})
