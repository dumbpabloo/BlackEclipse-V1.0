"""Typed failures for the quant-library bridge.

A missing wheel, a malformed series and a solver that did not converge are
different outcomes. Each carries a stable code and a `detail` payload so an
agent can act (install a group, fix the input, relax a constraint) instead of
guessing from a string.
"""

from __future__ import annotations

from typing import Any, Optional


class QuantLibraryError(ValueError):
    def __init__(self, code: str, message: str, *, detail: Optional[dict[str, Any]] = None,
                 status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail or {}
        self.status = status

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message,
                "detail": self.detail, "status": self.status}


def unavailable(library: str, *, capability: str = "", group: str = "",
                package: str = "", reason: str = "") -> QuantLibraryError:
    hint = f"pip install \"{package}\"" if package else ""
    detail: dict[str, Any] = {
        "library": library,
        "capability": capability or None,
        "group": group or None,
        "install": hint or None,
    }
    if reason:
        detail["reason"] = reason
    return QuantLibraryError(
        "LIBRARY_UNAVAILABLE",
        f"{library} is not installed, so {capability or 'this operation'} is unavailable."
        + (f" Install it with {hint}." if hint else " See ql_capabilities for install groups."),
        detail=detail,
        status=503,
    )


def invalid(message: str, **detail: Any) -> QuantLibraryError:
    return QuantLibraryError("INVALID_INPUT", message, detail=dict(detail))


def computation(message: str, **detail: Any) -> QuantLibraryError:
    return QuantLibraryError("COMPUTATION_FAILED", message, detail=dict(detail), status=422)


__all__ = ["QuantLibraryError", "computation", "invalid", "unavailable"]
