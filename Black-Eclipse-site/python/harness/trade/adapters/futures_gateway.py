"""CQG / Rithmic futures over an operator-run local gateway bridge.

CQG and Rithmic do not expose a public retail REST order API. CQG trades through
the CQG WebAPI / FIX sessions; Rithmic through R|API / FIX. Both require the
operator's own session, credentials and (usually) a Windows or Linux gateway
process. Eclipse therefore attaches exactly as it does for MT4: to a **local
bridge** the operator runs next to the gateway, speaking the same documented
JSON contract in `adapters/mt4_bridge.py`:

    GET  {bridgeUrl}/account  /positions  /orders  /quote?symbol=  /symbol?
    POST {bridgeUrl}/orders  /orders/{t}/cancel  /positions/{t}/close  …

Eclipse never stores a CQG/Rithmic password or FIX session key. `bridgeUrl` is
required; `bridgeSecretRef` (a secret NAME) becomes a Bearer token when set. A
bridge that answers 404/405 on a write is a named
`BRIDGE_EXECUTION_UNSUPPORTED` refusal, never a fabricated fill.

The two kinds differ only in their declared identity and notes; the wire contract
is the bridge's. `availability()` is True because the adapter is stdlib-only —
whether a gateway bridge actually answers is a connection fact reported by
`probe()`.
"""

from __future__ import annotations

from ..model import KIND_CQG, KIND_RITHMIC
from .mt4_bridge import MT4BridgeAdapter


class FuturesGatewayAdapter(MT4BridgeAdapter):
    """The shared futures bridge implementation; subclasses set identity."""

    venue = "futures gateway"
    provider = "futures_gateway"


class CqgAdapter(FuturesGatewayAdapter):
    kind = KIND_CQG
    venue = "CQG gateway"
    provider = "cqg"


class RithmicAdapter(FuturesGatewayAdapter):
    kind = KIND_RITHMIC
    venue = "Rithmic gateway"
    provider = "rithmic"


__all__ = ["CqgAdapter", "FuturesGatewayAdapter", "RithmicAdapter"]
