"""Cold-start launch and readiness helpers for the MetaTrader 5 adapter.

Split out of `mt5.py` to keep the adapter inside its size budget.
"""

from __future__ import annotations

import glob
import json
import os
import shutil
import time
from typing import Any, Optional

from ..adapter import AdapterUnavailable
from .credentials import resolve_secret_value

_TERMINAL_CANDIDATES = (
    r"C:\Program Files\MetaTrader 5\terminal64.exe",
    r"C:\Program Files\MetaTrader 5 Terminal\terminal64.exe",
    r"C:\Program Files (x86)\MetaTrader 5\terminal64.exe",
    r"C:\Program Files\MetaTrader 5 IC Markets\terminal64.exe",
    r"C:\Program Files\MetaTrader 5 EXNESS\terminal64.exe",
)


def discover_terminal_path(config: dict[str, Any]) -> Optional[str]:
    """Find terminal64.exe: explicit path, env override, common installs, PATH.

    A missing/blank configured path is not fatal — the terminal is usually in a
    standard Program Files folder (often under a broker-branded subfolder) or on
    PATH, so users who don't know the install path can leave the field blank.
    """
    explicit = str(config.get("terminalPath") or "").strip()
    env_path = str(
        os.environ.get("MT5_TERMINAL_PATH") or os.environ.get("BE_MT5_PATH") or ""
    ).strip()
    for value in (explicit, env_path):
        if value and os.path.isfile(value):
            return value
    for candidate in _TERMINAL_CANDIDATES:
        if os.path.isfile(candidate):
            return candidate
    found = shutil.which("terminal64.exe")
    if found:
        return found
    roots = (
        os.environ.get("ProgramFiles"),
        os.environ.get("ProgramFiles(x86)"),
        os.environ.get("LOCALAPPDATA"),
    )
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        for pattern in (
            os.path.join(root, "*", "terminal64.exe"),
            os.path.join(root, "*", "*", "terminal64.exe"),
        ):
            matches = sorted(glob.glob(pattern))
            if matches:
                return matches[0]
    return None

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


def server_hint(config: dict[str, Any], exc: AdapterUnavailable) -> AdapterUnavailable:
    """Make the common 'login+password but no server' MT5 failure actionable."""
    login = str(config.get("login") or "").strip()
    server = str(config.get("server") or "").strip()
    if login and not server:
        return AdapterUnavailable(
            "MT5_SERVER_REQUIRED",
            "MetaTrader 5 needs the broker server name to log in with a login and "
            "password (it is shown in the terminal's File › Login to Trade Account "
            "dialog or your broker email). Or log in once inside MT5 and leave the "
            "credential fields blank so Eclipse attaches to the saved account.",
            detail={"cause": exc.code},
        )
    return exc


def credential_kwargs(config: dict[str, Any]) -> dict[str, Any]:
    """Optional explicit MT5 login credentials for `mt5.initialize(...)`.

    When `login` (or `credentialRef`) is set, Eclipse logs the terminal into that
    account itself using the official API's `login`/`password`/`server` args.
    The password value never lives in the connection config: it is resolved from
    an env var or a `secret://` reference (the Settings form stores it encrypted
    in the vault as `secret://vault/<name>`). With neither set, the adapter keeps
    the attach/saved-login behavior.
    """
    login_raw = str(config.get("login") or "").strip()
    server = str(config.get("server") or "").strip()
    ref = str(config.get("credentialRef") or "").strip()
    if not ref and not login_raw:
        return {}
    if not ref:
        raise AdapterUnavailable(
            "MT5_PASSWORD_REQUIRED",
            "a MetaTrader 5 password is required with a login; enter it in the "
            "connection form (stored encrypted in the vault) or set credentialRef",
        )
    resolved = resolve_secret_value(
        ref, code="MT5_CREDENTIAL", label="MT5 password"
    )
    text = str(resolved or "").strip()
    password = text
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except ValueError as exc:
            raise AdapterUnavailable(
                "MT5_CREDENTIAL", "the MT5 credential JSON is invalid"
            ) from exc
        if not isinstance(data, dict):
            raise AdapterUnavailable(
                "MT5_CREDENTIAL", "the MT5 credential must be a JSON object"
            )
        login_raw = login_raw or str(data.get("login") or "").strip()
        password = str(data.get("password") or "")
        server = server or str(data.get("server") or "").strip()
    elif not login_raw and ":" in text:
        login_raw, _, password = text.partition(":")
    if not login_raw:
        raise AdapterUnavailable(
            "MT5_LOGIN_REQUIRED",
            "a MetaTrader 5 login number is required with a password",
        )
    try:
        login = int(login_raw)
    except (TypeError, ValueError) as exc:
        raise AdapterUnavailable(
            "MT5_LOGIN_INVALID", "the MetaTrader 5 login must be a number"
        ) from exc
    if not password:
        raise AdapterUnavailable(
            "MT5_PASSWORD_REQUIRED", "the MetaTrader 5 password is empty"
        )
    kwargs: dict[str, Any] = {"login": login, "password": password}
    if server:
        kwargs["server"] = server
    return kwargs


def launch_kwargs(path: str, config: dict[str, Any]) -> dict[str, Any]:
    """Build `mt5.initialize(...)` kwargs: path, timeout, portable, credentials."""
    kwargs: dict[str, Any] = {"path": path, "timeout": 10_000}
    if bool(config.get("portable")):
        kwargs["portable"] = True
    kwargs.update(credential_kwargs(config))
    return kwargs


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
