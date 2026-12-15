"""Cold-start launch and readiness helpers for the MetaTrader 5 adapter.

Split out of `mt5.py` to keep the adapter inside its size budget.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from ..adapter import AdapterUnavailable

_NOT_LOGGED_IN_AFTER_LAUNCH = (
    "Eclipse started MetaTrader 5 but no account was logged in; save the "
    "account login in the terminal (auto-login) or log in manually, then retry"
)
_NOT_CONNECTED_AFTER_LAUNCH = (
    "Eclipse started MetaTrader 5 but the terminal is not connected to its "
    "broker yet; check the terminal's connection and retry"
)
_ALGO_TRADING_DISABLED_AFTER_LAUNCH = (
    "Eclipse started MetaTrader 5 but Algo Trading is disabled in the terminal; "
    "enable Algo Trading and retry"
)


def initialize_until(
    mt5: Any,
    base_kwargs: dict[str, Any],
    *,
    deadline: Optional[float],
    poll: float,
    ipc_error: Any,
) -> None:
    """Initialize, retrying inside a launch deadline; a single attempt on attach.

    `mt5.initialize(path=...)` starts terminal64.exe when it is closed and waits
    for IPC. On a cold start that first handshake can time out while the GUI is
    still loading, so a launch retries until `deadline` (long timeout per call).
    Attaching to an already-running terminal keeps the original single attempt.
    """
    while True:
        kwargs = dict(base_kwargs)
        if deadline is not None:
            remaining = max(0.0, deadline - time.monotonic())
            kwargs["timeout"] = int(max(1_000, min(30_000, remaining * 1000)))
        raised: Optional[BaseException] = None
        try:
            initialized = mt5.initialize(**kwargs)
        except Exception as exc:  # noqa: BLE001 - some builds raise instead of returning False
            initialized = False
            raised = exc
        if initialized:
            return
        if deadline is None or time.monotonic() >= deadline:
            if raised is not None:
                raise AdapterUnavailable(
                    "IPC_FAILED", f"MetaTrader 5 initialization failed: {raised}"
                ) from raised
            raise ipc_error(mt5, "MetaTrader 5 initialization failed")
        try:
            mt5.shutdown()
        except Exception:  # noqa: BLE001 - best-effort between attempts
            pass
        time.sleep(min(poll, max(0.0, deadline - time.monotonic())))


def wait_until_ready(
    mt5: Any,
    *,
    require_trading: bool,
    deadline: float,
    poll: float,
) -> None:
    """Wait for a freshly launched terminal to finish logging in, then verify it."""
    account = None
    terminal = None
    while True:
        try:
            terminal = mt5.terminal_info()
        except Exception:  # noqa: BLE001 - treat an unreadable terminal as pending
            terminal = None
        try:
            account = mt5.account_info()
        except Exception:  # noqa: BLE001 - treat an unreadable account as pending
            account = None
        connected = terminal is None or bool(getattr(terminal, "connected", False))
        if account is not None and connected:
            if (
                require_trading
                and terminal is not None
                and not bool(getattr(terminal, "trade_allowed", False))
            ):
                raise AdapterUnavailable(
                    "ALGO_TRADING_DISABLED", _ALGO_TRADING_DISABLED_AFTER_LAUNCH
                )
            return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            if account is None:
                raise AdapterUnavailable("NOT_LOGGED_IN", _NOT_LOGGED_IN_AFTER_LAUNCH)
            if not connected:
                raise AdapterUnavailable(
                    "TERMINAL_NOT_CONNECTED", _NOT_CONNECTED_AFTER_LAUNCH
                )
            return
        time.sleep(min(poll, remaining))
