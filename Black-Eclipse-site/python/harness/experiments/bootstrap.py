"""Boot wiring for experiments/swarms on the ONE agent-memory connection."""

from __future__ import annotations

from typing import Any, Optional

from .rd_tools import register_rd_tools
from .service import ExperimentService
from .swarm import SwarmService
from .tools import register_experiment_tools


def install_experiments_layer(host: Any) -> Optional[ExperimentService]:
    """Attach the experiment service + tools to an existing AgenticService."""
    try:
        service = ExperimentService(host)
        swarm = SwarmService(host, store=service.store)
        host.experiments = service
        host.swarms = swarm
        register_experiment_tools(host.registry)
        register_rd_tools(host.registry, host)
        return service
    except Exception:  # noqa: BLE001 - additive layer must never block boot
        host.experiments = None
        host.swarms = None
        return None


def experiments_for(host: Any) -> ExperimentService:
    service = getattr(host, "experiments", None)
    if service is None:
        service = install_experiments_layer(host)
    if service is None:
        raise RuntimeError("experiments layer unavailable")
    return service


__all__ = ["experiments_for", "install_experiments_layer"]
