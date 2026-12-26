"""Paper-trading boot wiring.

Constructs the ONE forward paper ledger on the harness SQLite database,
attaches it to `service.paper_ledger`, and registers the simulation-only agent
tools. Best-effort: a failure leaves paper trading unavailable rather than
blocking boot. No broker connection is opened and no live path is imported.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from .store import PaperLedger, get_default_ledger, set_default_ledger

log = logging.getLogger("harness.paper")


def install_paper_layer(service: Any) -> Optional[PaperLedger]:
    try:
        ledger = PaperLedger()
        service.paper_ledger = ledger
        set_default_ledger(ledger)
        from .tools import register_paper_tools

        register_paper_tools(service.registry)
        from .shadow_tools import register_shadow_tools

        register_shadow_tools(service.registry)
        try:
            from ..trade_learning.signal_quality import register_signal_quality_tools

            register_signal_quality_tools(service.registry)
        except Exception:  # noqa: BLE001 - optional tool family
            log.debug("signal quality tools unavailable", exc_info=True)
        return ledger
    except Exception:  # noqa: BLE001 - never block boot
        service.paper_ledger = None
        log.warning("forward paper trading unavailable", exc_info=True)
        return None


def get_ledger() -> PaperLedger:
    return get_default_ledger()


__all__ = ["get_ledger", "install_paper_layer"]
