"""Options Lab boot wiring (saved strategies on the harness SQLite store)."""

from __future__ import annotations

import logging
from typing import Any, Optional

from .store import OptionsLabStore

log = logging.getLogger("harness.options_lab")


def install_options_lab_layer(service: Any) -> Optional[OptionsLabStore]:
    try:
        store = OptionsLabStore()
        service.options_lab = store
        return store
    except Exception:  # noqa: BLE001 - never block boot
        service.options_lab = None
        log.warning("options lab store unavailable", exc_info=True)
        return None


__all__ = ["install_options_lab_layer"]
