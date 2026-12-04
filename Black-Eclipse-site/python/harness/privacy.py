"""The app-wide privacy mode for the Python runtime.

WHY THIS MODULE EXISTS: the mode used to be read from `ECLIPSE_PRIVACY` at each
call site. That env var is now only the MACHINE DEFAULT — the operator's saved
choice (Settings › AI › Privacy) arrives with every run's model settings and is
recorded here, so every Python surface that asks about privacy (chat models,
vision, decisions) agrees without each one needing the settings payload.

Precedence: the last per-run saved choice wins; with none, the env default
applies. `None` means "no saved choice has reached this process yet" — never
silently off.
"""

from __future__ import annotations

import os

LOCAL_MODELS_VALUES = frozenset(
    {
        "local-models",
        "local_models",
        "local",
        "local-only",
        "local_only",
        "no-cloud",
        "nocloud",
    }
)

ValidModes = ("off", "local-models")

# The saved operator choice most recently seen on a run's model settings.
_override: str | None = None


def privacy_env_local_models() -> bool:
    """True when the process environment asks for local-only (the machine default)."""
    return (os.environ.get("ECLIPSE_PRIVACY", "").strip().lower() in LOCAL_MODELS_VALUES)


def set_app_privacy_mode(mode: str | None) -> None:
    """Record the resolved mode from a run's model settings.

    An unknown value is ignored (treated as "no saved choice") so a malformed
    payload can never turn local-only mode off by accident.
    """
    global _override
    if mode in ValidModes:
        _override = mode


def clear_app_privacy_mode() -> None:
    """Forget the saved choice (tests / a fresh configuration read)."""
    global _override
    _override = None


def app_privacy_local_models() -> bool:
    """The effective mode for this process: saved choice, else the env default."""
    if _override is not None:
        return _override == "local-models"
    return privacy_env_local_models()


__all__ = [
    "LOCAL_MODELS_VALUES",
    "app_privacy_local_models",
    "clear_app_privacy_mode",
    "privacy_env_local_models",
    "set_app_privacy_mode",
]
