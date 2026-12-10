"""Boot wiring for the quant-library bridge.

Best-effort, like every optional layer: a failure leaves the tools unregistered
rather than blocking boot. Nothing here imports an optional library at boot —
registration is cheap, and `ql_capabilities` probes on demand.
"""

from __future__ import annotations

import logging
from typing import Any

log = logging.getLogger("harness.quantlibs")


def install_quantlib_layer(service: Any) -> None:
    try:
        from .tools import register_quantlib_tools

        register_quantlib_tools(service.registry)
        service.quantlibs_available = True
    except Exception:  # noqa: BLE001 - optional layer must never block boot
        service.quantlibs_available = False
        log.warning("quant-library bridge unavailable", exc_info=True)


__all__ = ["install_quantlib_layer"]
