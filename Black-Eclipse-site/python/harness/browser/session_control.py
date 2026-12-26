"""Shared human/agent browser ownership state machine (`SessionControl`).

Tracks who currently controls a browser tab (`unclaimed` | `agent` | `human`),
advances a monotonic ``epoch`` on every handoff or navigation so stale agent
actions are rejected cleanly, and bounds accessibility snapshots to ~20 KB.
"""

from __future__ import annotations

import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Literal, Optional

Owner = Literal["unclaimed", "agent", "human"]
MAX_ARIA_SNAPSHOT_BYTES = 20_000


class SessionControlError(RuntimeError):
    """Raised when a caller attempts to act without holding session ownership."""


@dataclass(frozen=True)
class BrowserControlState:
    tab_id: str
    owner: Owner = "unclaimed"
    epoch: int = 0
    url: str = ""
    title: str = ""
    updated_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def compact_aria_snapshot(raw_snapshot: str, *, max_bytes: int = MAX_ARIA_SNAPSHOT_BYTES) -> str:
    """Truncate an accessibility snapshot safely to the byte budget."""
    text = (raw_snapshot or "").strip()
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    clipped = encoded[:max_bytes].decode("utf-8", errors="ignore")
    return f"{clipped}\n... [truncated to {max_bytes} bytes]"


class SessionControl:
    """Thread-safe ownership coordinator for collaborative human + agent browsing."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tabs: dict[str, BrowserControlState] = {}

    def get(self, tab_id: str) -> BrowserControlState:
        with self._lock:
            return self._tabs.get(tab_id, BrowserControlState(tab_id=tab_id))

    def claim(self, tab_id: str, owner: Owner) -> BrowserControlState:
        if owner not in ("unclaimed", "agent", "human"):
            raise ValueError(f"Invalid owner: {owner}")
        with self._lock:
            prev = self._tabs.get(tab_id, BrowserControlState(tab_id=tab_id))
            next_state = BrowserControlState(
                tab_id=tab_id,
                owner=owner,
                epoch=prev.epoch + 1,
                url=prev.url,
                title=prev.title,
                updated_at=time.time(),
            )
            self._tabs[tab_id] = next_state
            return next_state

    def take_human_control(self, tab_id: str) -> BrowserControlState:
        return self.claim(tab_id, "human")

    def return_to_agent(self, tab_id: str) -> BrowserControlState:
        return self.claim(tab_id, "agent")

    def on_navigation(self, tab_id: str, *, url: str, title: str = "") -> BrowserControlState:
        with self._lock:
            prev = self._tabs.get(tab_id, BrowserControlState(tab_id=tab_id))
            next_state = BrowserControlState(
                tab_id=tab_id,
                owner=prev.owner,
                epoch=prev.epoch + 1,
                url=url,
                title=title or prev.title,
                updated_at=time.time(),
            )
            self._tabs[tab_id] = next_state
            return next_state

    def assert_agent_can_act(self, tab_id: str, *, expected_epoch: Optional[int] = None) -> None:
        state = self.get(tab_id)
        if state.owner == "human":
            raise SessionControlError("User currently has control of this browser tab.")
        if expected_epoch is not None and state.epoch != expected_epoch:
            raise SessionControlError(
                f"Stale browser action (expected epoch {expected_epoch}, current {state.epoch})."
            )


_GLOBAL_CONTROL: Optional[SessionControl] = None
_LOCK = threading.Lock()


def get_session_control() -> SessionControl:
    global _GLOBAL_CONTROL
    with _LOCK:
        if _GLOBAL_CONTROL is None:
            _GLOBAL_CONTROL = SessionControl()
        return _GLOBAL_CONTROL
