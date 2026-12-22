"""Boot wiring for native Research Mode on the ONE runtime/store/event bus."""

from __future__ import annotations

from typing import Any, Optional

from .service import ResearchService
from .tools import register_research_tools


def install_research_layer(host: Any) -> Optional[ResearchService]:
    existing = getattr(host, "research", None)
    if existing is not None:
        register_research_tools(getattr(host, "registry", None)) if getattr(host, "registry", None) is not None else None
        return existing
    try:
        service = ResearchService(host)
        host.research = service
        registry = getattr(host, "registry", None)
        if registry is not None:
            register_research_tools(registry)
        service.install()
        return service
    except Exception:  # noqa: BLE001 - additive layer must never block boot
        host.research = None
        return None


def research_for(host: Any) -> ResearchService:
    service = getattr(host, "research", None)
    if service is None:
        service = install_research_layer(host)
    if service is None:
        raise RuntimeError("research mode layer unavailable")
    return service


__all__ = ["install_research_layer", "research_for"]
