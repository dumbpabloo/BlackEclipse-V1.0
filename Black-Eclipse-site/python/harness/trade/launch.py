"""Small helpers shared by the broker service and order preview.

Kept out of `service.py` so the service stays inside its size budget.
"""

from __future__ import annotations

from typing import Any

from .adapter import AdapterUnavailable
from .model import BrokerConnection, ConnectionMode, OrderIntent, TradeRefused

#: Transient launch/IPC failures that can happen before any order exists to
#: send. A preview (which never sends) is safe to retry once on the same cycle.
PREVIEW_RETRY_CODES = frozenset({
    "TERMINAL_NOT_RUNNING", "IPC_FAILED", "TIMEOUT", "NO_IPC",
    "NOT_INITIALIZED", "MT5_UNAVAILABLE", "INVALID_HANDLE",
})


def adapter_config(connection: BrokerConnection) -> dict[str, Any]:
    """The stored config plus the connection's mode.

    Most REST adapters infer demo/real from their endpoint, but an attach-style
    venue (MT5, moomoo OpenD) has no endpoint to read it from. Passing the mode
    here is transient: it is never persisted and `validate_config` still owns
    the stored shape.
    """
    config = dict(connection.config or {})
    mode = (
        connection.mode.value
        if isinstance(connection.mode, ConnectionMode)
        else str(connection.mode)
    )
    config["mode"] = mode
    return config


def adapter_preview(adapter: Any, intent: OrderIntent) -> dict[str, Any]:
    """Run `order_preview`, retrying once only on a transient launch/IPC error.

    Nothing has been authorized or sent at this stage, so a cold-start failure
    can safely be retried within the same bot cycle.
    """
    for attempt in range(2):
        try:
            return adapter.order_preview(intent)
        except AdapterUnavailable as exc:
            if attempt == 0 and exc.code in PREVIEW_RETRY_CODES:
                continue
            raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    raise AssertionError("unreachable")
