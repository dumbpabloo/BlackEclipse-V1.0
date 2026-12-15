"""Boot wiring for the persistent conversation layer."""

from __future__ import annotations

import logging
from typing import Any

log = logging.getLogger("harness.conversations.bootstrap")


def install_conversation_layer(service: Any) -> bool:
    """Construct the process-wide conversation service and register its tools."""
    if getattr(service, "conversations", None) is not None:
        return True
    try:
        from .service import ConversationService  # noqa: PLC0415
        from .tools import register_conversation_tools  # noqa: PLC0415

        conversations = ConversationService(service)
        service.conversations = conversations
        register_conversation_tools(service.registry)
        return True
    except Exception:  # noqa: BLE001 - a failure never blocks boot
        log.warning("conversation layer unavailable", exc_info=True)
        service.conversations = None
        return False


__all__ = ["install_conversation_layer"]
