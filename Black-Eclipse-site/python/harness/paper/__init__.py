"""Forward paper trading: a durable, simulation-only ledger.

A paper account records orders, fills, positions and marked NAV. It never
contacts a broker and never places a live order. Missing prices produce an
explicit refusal / `available: false`, never a fabricated valuation.
"""

from .store import (
    PaperError,
    PaperLedger,
    get_default_ledger,
    reset_default_ledger,
    set_default_ledger,
)
from .shadow import bind_shadow_account

__all__ = [
    "PaperError",
    "PaperLedger",
    "bind_shadow_account",
    "get_default_ledger",
    "reset_default_ledger",
    "set_default_ledger",
]
