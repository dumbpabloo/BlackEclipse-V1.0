"""Vault-backed model credentials for SCHEDULED runs.

Interactive chat carries the operator's credential per request (the TS front door
resolves it from the encrypted Settings vault). A scheduled run — a goal turn, a
loop tick, an automation — has no request to carry it, so it used to rely on
``HARNESS_TASK_API_KEY`` / ``HARNESS_JOB_API_KEY``. Those are a SNAPSHOT of the
env at the moment the Python child was spawned. A key saved *after* the runtime
started therefore never reached it, and every later goal turn failed with
"Provider '…' is not configured (missing API key)" even though Settings showed
the key.

This module asks the front door (which owns the vault) for the PINNED provider's
credential at turn time, so the key and the provider resolve together and the
result survives a runtime restart. The key is kept in memory only, never
logged, never written to disk, and never included in an error message.

Wire contract (``GET {HARNESS_CALLBACK_URL}/api/harness/model-settings``):
``{"provider","model","baseUrl","apiKey","vaultConfigured","vaultError"}``.
A ``null`` key with ``vaultConfigured``/``vaultError`` means the key EXISTS but
could not be delivered — a different, actionable failure from "no key configured".
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Optional

log = logging.getLogger("harness.model_credentials")

#: Short cache: a goal turn is a network round-trip already, and the scheduler
#: may dispatch several turns back to back. A value saved in Settings shows up
#: within this window with no restart.
_TTL_SECONDS = 15.0
#: A failed delivery is retried sooner, so a restarted front door recovers fast.
_FAILURE_TTL_SECONDS = 3.0
#: The front door is loopback; a slow answer must never stall a scheduler tick.
_TIMEOUT_SECONDS = 2.0

_OK = "ok"
_ABSENT = "absent"
_UNDELIVERED = "undelivered"

#: (expires_at, provider, resolution)
_CACHE: dict[str, tuple[float, "CredentialResolution"]] = {}
_LOCK = threading.Lock()


@dataclass(frozen=True)
class CredentialResolution:
    """The outcome of one credential lookup.

    ``status`` is ``ok`` (a key or a keyless provider), ``absent`` (the vault
    answered and has no key for this provider), or ``undelivered`` (a key may
    exist but could not be read/reached). ``detail`` is safe to log: it never
    contains a credential.
    """

    api_key: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    source: str = "none"
    status: str = _ABSENT
    detail: str = ""
    provider: Optional[str] = None

    @property
    def has_key(self) -> bool:
        return bool(self.api_key)


def reset_cache() -> None:
    """Test seam: forget every cached resolution."""
    with _LOCK:
        _CACHE.clear()


def _callback_url() -> str:
    return (
        os.environ.get("HARNESS_CALLBACK_URL")
        or f"http://127.0.0.1:{os.environ.get('PORT', '3000')}"
    ).strip().rstrip("/")


def _operator_token() -> Optional[str]:
    for name in ("HARNESS_RUNTIME_OPERATOR_TOKEN", "CRON_SECRET", "HARNESS_AUTH_SECRET"):
        value = (os.environ.get(name) or "").strip()
        if value and value != "change-me-to-a-random-secret":
            return value
    return None


def _fetch_from_front_door(
    provider: str, model: str, base_url: str,
) -> dict:
    """One bounded GET to the front door. Raises on transport/HTTP failure."""
    query = urllib.parse.urlencode({
        "provider": provider,
        **({"model": model} if model else {}),
        **({"baseUrl": base_url} if base_url else {}),
    })
    request = urllib.request.Request(
        f"{_callback_url()}/api/harness/model-settings?{query}",
        method="GET",
        headers={"accept": "application/json"},
    )
    token = _operator_token()
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=_TIMEOUT_SECONDS) as response:
        payload = json.loads(response.read().decode("utf-8") or "{}")
    return payload if isinstance(payload, dict) else {}


def _classify(payload: dict) -> CredentialResolution:
    api_key = str(payload.get("apiKey") or "").strip() or None
    base_url = str(payload.get("baseUrl") or "").strip() or None
    model = str(payload.get("model") or "").strip() or None
    provider = str(payload.get("provider") or "").strip() or None
    if api_key:
        return CredentialResolution(
            api_key=api_key, base_url=base_url, model=model,
            source="vault", status=_OK, provider=provider,
        )
    # The front door answered but held no usable key. Only call it "absent" when
    # it is certain; a decrypt failure / storage error is a delivery problem.
    if payload.get("vaultError") or (payload.get("vaultConfigured") and not api_key):
        return CredentialResolution(
            base_url=base_url, model=model, source="vault", status=_UNDELIVERED,
            detail="the key is stored in Settings but the front door could not read it",
            provider=provider,
        )
    return CredentialResolution(
        base_url=base_url, model=model, source="vault", status=_ABSENT,
        detail="the vault holds no key for this provider", provider=provider,
    )


def resolve_active_model_settings() -> Optional[CredentialResolution]:
    """The operator's currently selected default provider/model/key.

    Scheduled bots, task runs and loops have no request of their own; before
    this they fell back to env defaults (`ollama/llama3.1`) and failed even
    though Settings had a working selected model. Ask the front door for the
    active selection (GET /api/harness/model-settings with no provider) and
    cache it briefly. Returns None when the front door is unreachable or has no
    active provider/model, so callers can fall back to their env default
    without inventing a model.
    """
    cached = _cache_get("__active__")
    if cached is not None:
        return cached
    try:
        payload = _fetch_from_front_door("", "", "")
    except Exception:  # noqa: BLE001 - unreachable front door keeps env fallback
        return None
    provider = str(payload.get("provider") or "").strip()
    model = str(payload.get("model") or "").strip()
    if not provider or not model:
        return None
    resolution = CredentialResolution(
        api_key=str(payload.get("apiKey") or "").strip() or None,
        base_url=str(payload.get("baseUrl") or "").strip() or None,
        model=model,
        source="vault",
        status=_OK,
        provider=provider,
    )
    _cache_put("__active__", resolution)
    return resolution


def _cache_get(provider: str) -> Optional[CredentialResolution]:
    with _LOCK:
        entry = _CACHE.get(provider)
        if entry is None:
            return None
        expires_at, resolution = entry
        if time.monotonic() >= expires_at:
            _CACHE.pop(provider, None)
            return None
        return resolution


def _cache_put(provider: str, resolution: CredentialResolution) -> None:
    ttl = _TTL_SECONDS if resolution.status == _OK else _FAILURE_TTL_SECONDS
    with _LOCK:
        _CACHE[provider] = (time.monotonic() + ttl, resolution)


def _provider_needs_key(provider: str) -> Optional[bool]:
    """True/False for a known provider, None when the catalog does not know it."""
    try:
        from .models import PROVIDER_CATALOG  # noqa: PLC0415 - avoids a cycle

        spec = PROVIDER_CATALOG.get(provider)
    except Exception:  # noqa: BLE001 - a catalog import failure is not fatal here
        return None
    if spec is None:
        return None
    return not bool(getattr(spec, "keyless", False) or getattr(spec, "local", False))


def resolve_credentials(
    provider: str, model: str = "", base_url: str = "", *, env_key: Optional[str] = None,
) -> CredentialResolution:
    """Resolve the pinned provider's credential, vault first on a cache miss.

    An explicit ``env_key`` (already in the worker's env) is used without any
    HTTP call, so a healthy install behaves exactly as before. Only a keyless /
    local provider is allowed to resolve with no key.
    """
    provider = str(provider or "").strip()
    if not provider:
        return CredentialResolution(status=_ABSENT, detail="no provider resolved")
    if env_key:
        return CredentialResolution(api_key=env_key, source="env", status=_OK)
    needs_key = _provider_needs_key(provider)
    if needs_key is False:
        return CredentialResolution(source="env", status=_OK, detail="keyless provider")
    if needs_key is None:
        return CredentialResolution(
            status=_ABSENT, detail=f"unknown provider {provider!r}",
        )

    cached = _cache_get(provider)
    if cached is not None:
        return cached

    try:
        payload = _fetch_from_front_door(provider, model, base_url)
    except urllib.error.HTTPError as exc:
        resolution = CredentialResolution(
            source="vault", status=_UNDELIVERED,
            detail=f"model-settings answered HTTP {exc.code}",
        )
    except Exception as exc:  # noqa: BLE001 - transport failure is a status, not a crash
        resolution = CredentialResolution(
            source="vault", status=_UNDELIVERED,
            detail=f"model-settings unreachable: {type(exc).__name__}",
        )
    else:
        resolution = _classify(payload)
    _cache_put(provider, resolution)
    if resolution.status == _UNDELIVERED:
        log.warning("model credentials not delivered for %s: %s", provider, resolution.detail)
    return resolution


__all__ = [
    "CredentialResolution",
    "resolve_credentials",
    "reset_cache",
]
