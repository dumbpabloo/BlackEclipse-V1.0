"""Agent-verified in-app visual pipeline (`visual_preview` -> `visual_render`).

Provides:
- ``validator``: linear-time HTML validation, viewport-unit rejection, local
  file/image magic-byte safety checks, and theme/bootstrap injection.
- ``proxy``: SSRF-hardened host/IP validation and DNS-pinning helpers for
  isolated preview rendering.
- ``store``: artifact persistence (reusing ``LocalArtifactStorage``), HMAC
  URL signing, `.html.txt` sidecars, viewer-theme memory, and recovery ring.
- ``renderer``: headless Chrome/Chromium capture over the DevTools Protocol
  (``websockets``, no Playwright dependency) with honest degradation when no
  browser binary is installed.
- ``tools``: ``visual_preview`` and ``visual_render`` tool definitions.
"""

from .store import VisualArtifactStore, get_visual_store
from .tools import register_visual_tools

__all__ = [
    "VisualArtifactStore",
    "get_visual_store",
    "register_visual_tools",
]
