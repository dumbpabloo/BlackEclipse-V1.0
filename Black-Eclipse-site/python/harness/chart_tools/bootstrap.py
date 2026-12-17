"""Boot wiring for the Chart Tool service (best-effort, idempotent)."""

from __future__ import annotations

import logging
from typing import Any, Optional

from .service import ChartToolService
from .store import ChartToolStore

log = logging.getLogger("harness.chart_tools")

_SINGLETON: Optional[ChartToolService] = None


def get_chart_tools_service() -> Optional[ChartToolService]:
    return _SINGLETON


def set_chart_tools_service(service: Optional[ChartToolService]) -> None:
    global _SINGLETON
    _SINGLETON = service


def install_chart_tools_layer(service: Any) -> bool:
    try:
        store = ChartToolStore(service.store)
        svc = ChartToolService(store)
        service.chart_tools_store = store
        service.chart_tools = svc
        set_chart_tools_service(svc)
        from .tools import register_chart_tools  # noqa: PLC0415

        register_chart_tools(service.registry)
        return True
    except Exception:  # noqa: BLE001 - never block boot
        log.warning("Chart Tool runtime unavailable", exc_info=True)
        service.chart_tools_store = None
        service.chart_tools = None
        set_chart_tools_service(None)
        return False


__all__ = ["get_chart_tools_service", "install_chart_tools_layer", "set_chart_tools_service"]
