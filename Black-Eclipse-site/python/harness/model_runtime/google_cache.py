"""Explicit Gemini context caching (W25), optional and never load-bearing.

Gemini caches a stable prefix implicitly. An EXPLICIT `cachedContents` entry can
cut cost further, but it is a create-call with a TTL and a provider-side object,
so it is:

  * off unless `HARNESS_GOOGLE_EXPLICIT_CACHE=1`;
  * only attempted above a minimum prefix size;
  * ALWAYS allowed to fail - the caller falls back to implicit caching and says
    why in the trace.

The SDK import happens inside the creator, so a runtime without `google-genai`
still serves Gemini normally.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Callable, Optional

#: Below this, an explicit cache is more overhead than it saves (~2k tokens).
MIN_CHARS = 8_000
DEFAULT_TTL_S = 3600


@dataclass(frozen=True)
class GoogleCacheResult:
    name: Optional[str]
    reason: str = ""

    @property
    def ok(self) -> bool:
        return bool(self.name)


def enabled(env: Optional[dict[str, str]] = None) -> bool:
    source = env if env is not None else os.environ
    return str(source.get("HARNESS_GOOGLE_EXPLICIT_CACHE") or "").strip().lower() in (
        "1", "on", "true", "yes",
    )


def _default_create(*, api_key: str, model: str, content: str, ttl_seconds: int) -> str:
    from google import genai  # noqa: PLC0415 - optional dependency

    client = genai.Client(api_key=api_key)
    cache = client.caches.create(
        model=model,
        contents=[content],
        config={"ttl": f"{int(ttl_seconds)}s"},
    )
    return str(getattr(cache, "name", "") or "")


def create_google_cache(
    *,
    api_key: str,
    model: str,
    content: str,
    ttl_seconds: int = DEFAULT_TTL_S,
    create: Optional[Callable[..., str]] = None,
    env: Optional[dict[str, str]] = None,
) -> GoogleCacheResult:
    """Create an explicit cache, or explain why the implicit path is used."""
    if not enabled(env):
        return GoogleCacheResult(None, "disabled")
    if not api_key:
        return GoogleCacheResult(None, "no api key")
    if len(content or "") < MIN_CHARS:
        return GoogleCacheResult(None, f"prefix below {MIN_CHARS} chars")
    maker = create or _default_create
    try:
        name = str(maker(
            api_key=api_key, model=model, content=content,
            ttl_seconds=max(60, int(ttl_seconds)),
        ) or "")
    except Exception as exc:  # noqa: BLE001 - explicit cache is best-effort
        return GoogleCacheResult(None, f"{type(exc).__name__}: {exc}"[:200])
    if not name:
        return GoogleCacheResult(None, "provider returned no cache name")
    return GoogleCacheResult(name)


__all__ = [
    "DEFAULT_TTL_S",
    "MIN_CHARS",
    "GoogleCacheResult",
    "create_google_cache",
    "enabled",
]
