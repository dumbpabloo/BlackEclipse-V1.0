"""Shared runtime state and authorization for the FastAPI front door.

This module owns the ONE process-wide `AgenticService`, the operator
authorization dependencies, and the identity/tenancy boundary helpers. It is
imported by `main.py` (which re-exports the public names) and by the route
routers, so a router never has to import `main` (which would be circular).

Nothing here is agentic logic: it is the transport/authorization seam.
"""

from __future__ import annotations

import threading
from typing import Any, Optional

from fastapi import HTTPException, Request

from .service import AgenticService


class _LazyService:
    """Construct the process-wide `AgenticService` on first use.

    Importing `harness.main` must not boot every subsystem: the runtime builds
    the instance on the first attribute access (or when `/health` is asked to
    describe it). Env vars still apply because callers set them before import,
    which is before first use.
    """

    __slots__ = ("_instance", "_lock")

    def __init__(self) -> None:
        object.__setattr__(self, "_instance", None)
        object.__setattr__(self, "_lock", threading.Lock())

    def _get(self) -> AgenticService:
        instance = object.__getattribute__(self, "_instance")
        if instance is None:
            lock = object.__getattribute__(self, "_lock")
            with lock:
                instance = object.__getattribute__(self, "_instance")
                if instance is None:
                    instance = AgenticService()
                    object.__setattr__(self, "_instance", instance)
        return instance

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__") and name.endswith("__"):
            raise AttributeError(name)
        return getattr(self._get(), name)

    def __setattr__(self, name: str, value: Any) -> None:
        if name in ("_instance", "_lock"):
            object.__setattr__(self, name, value)
        else:
            setattr(self._get(), name, value)

    def __delattr__(self, name: str) -> None:
        if name in ("_instance", "_lock"):
            object.__delattr__(self, name)
        else:
            delattr(self._get(), name)

    def __dir__(self) -> list[str]:
        return dir(self._get())

    def __repr__(self) -> str:
        instance = object.__getattribute__(self, "_instance")
        return f"<LazyService {instance!r}>" if instance is not None else "<LazyService unbuilt>"

    def __bool__(self) -> bool:
        return True


# The single, process-wide runtime service proxy. Construction is deferred to
# first use (`peek_service()` returns the built instance without forcing it, so
# `/health/live` stays constant-time). Env vars (DB paths, MCP config) still
# apply because callers set them before import, before any first use.
service = _LazyService()


def peek_service() -> Optional[AgenticService]:
    """The built service, or None if it has not been constructed yet."""
    return object.__getattribute__(service, "_instance")

_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}

# ── Identity / tenancy boundary ──────────────────────────────────────────────
# Black Eclipse is a SINGLE-USER LOCAL application by default. This block names the
# concepts that must never be conflated, so a caller cannot mistake a
# caller-supplied label for authorization:
#
#   * AUTHENTICATION — OPT-IN. The Next.js front door enforces a signed-in user
#     when `HARNESS_AUTH` resolves on: explicitly, or automatically when the app
#     is bound beyond loopback (or is a production build). The default local case
#     stays accountless, so zero-config still works. The Python runtime is reached
#     only by the front door over loopback / the operator token.
#   * TENANCY ISOLATION — session-scoped when authentication is ON: `userId` is the
#     authenticated user and `scope` comes from the session, never the request body.
#     When auth is OFF, `userId`/`scopeId` are self-asserted scope FILTER labels.
#   * OPERATOR AUTHORIZATION — transport/token only (loopback or the runtime
#     secret), enforced by `require_operator`; never a request-body flag.
#   * SCOPE FILTERING — enforced as filters in retrieval/listing. It is a trust
#     boundary only when authentication is on; otherwise it is a correctness
#     boundary over caller-supplied labels.
#
# The app must NEVER be presented as multi-user secure unless the front door
# actually requires authentication. A non-loopback bind without a configured
# operator secret is flagged loudly at startup and in `/health`.
IDENTITY_BOUNDARY: dict[str, str] = {
    "authentication": "opt-in — enforced by the front door when HARNESS_AUTH is on (auto-on beyond loopback)",
    "tenancyIsolation": (
        "session-scoped when authentication is on; otherwise single local operator where "
        "userId/scopeId are self-asserted scope labels, never identities"
    ),
    "operatorAuthorization": (
        "transport/token only (loopback or the runtime secret); never a request-body flag"
    ),
    "scopeFiltering": (
        "enforced as filters for retrieval/listing, but caller-supplied and therefore "
        "not a trust boundary"
    ),
}

_OPERATOR_SECRET_PLACEHOLDER = "change-me-to-a-random-secret"

# Host headers a loopback listener may legitimately receive. The peer address
# alone is NOT enough to trust a request: a DNS-rebinding page can make the
# browser resolve its own domain to 127.0.0.1, so the TCP peer is loopback while
# the request is attacker-controlled. Requiring the HTTP Host header to name
# loopback as well closes that path; the Next.js front door and direct local
# callers both send `127.0.0.1:<port>` / `localhost:<port>`.
_LOOPBACK_HOSTNAMES = {"127.0.0.1", "localhost", "::1", "[::1]", "testserver"}


def _host_header_is_loopback(request: Request) -> bool:
    raw = (request.headers.get("host") or "").strip().lower()
    if not raw:
        return False
    if raw.startswith("["):
        name = raw.split("]", 1)[0] + "]"
    elif raw.count(":") == 1:
        name = raw.rsplit(":", 1)[0]
    else:
        name = raw
    return name in _LOOPBACK_HOSTNAMES


def _hostname_of_authority(authority: str) -> str:
    raw = (authority or "").strip().lower()
    if not raw:
        return ""
    if raw.startswith("["):
        return raw.split("]", 1)[0] + "]"
    if raw.count(":") == 1:
        return raw.rsplit(":", 1)[0]
    return raw


def _origin_header_is_loopback(origin: str) -> bool:
    """True when a browser `Origin` header names a loopback http(s) origin.

    A DNS-rebound page can forge the Host header? No — Host still carries its
    domain and is rejected above. This second check closes ordinary cross-site
    requests from any web page while still allowing the desktop app's own
    loopback origin (which reaches the runtime through the Rust proxy, so the
    Host the runtime sees is the proxy's 127.0.0.1 while Origin is the app's
    http://127.0.0.1:3100).
    """
    raw = (origin or "").strip().lower()
    if not raw or raw == "null":
        return False
    scheme, sep, rest = raw.partition("://")
    if not sep or scheme not in ("http", "https"):
        return False
    authority = rest.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if not authority:
        return False
    return _hostname_of_authority(authority) in _LOOPBACK_HOSTNAMES


def _is_loopback(request: Request) -> bool:
    client = request.client
    host = (client.host if client else "") or ""
    if not (host in _LOOPBACK_HOSTS and _host_header_is_loopback(request)):
        return False
    # Browser metadata: a cross-site page cannot borrow loopback trust by
    # sending a simple request (fetch no-cors / form POST) directly to the
    # Python port. Non-browser local callers send neither header.
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site == "cross-site":
        return False
    origin = request.headers.get("origin")
    if origin is not None and not _origin_header_is_loopback(origin):
        return False
    return True


#: Operator secrets in precedence order (W27). The first is the vault-backed
#: always-on host token the desktop can store in Settings; the other two are the
#: historical deployment secrets, kept as fallbacks.
_OPERATOR_SECRET_ENVS = (
    "HARNESS_RUNTIME_OPERATOR_TOKEN",
    "CRON_SECRET",
    "HARNESS_AUTH_SECRET",
)


def _operator_secrets() -> list[str]:
    import os

    seen: list[str] = []
    for name in _OPERATOR_SECRET_ENVS:
        value = (os.environ.get(name) or "").strip()
        if value and value != _OPERATOR_SECRET_PLACEHOLDER and value not in seen:
            seen.append(value)
    return seen


def _operator_secret_configured() -> bool:
    return bool(_operator_secrets())


def deployment_exposure(host: Optional[str] = None) -> dict[str, Any]:
    """Describe the runtime's network exposure honestly.

    `exposed` is True when the runtime is bound beyond loopback without a
    configured operator secret — i.e. reachable by another machine while every
    mutation still authenticates only by transport/token. That configuration is
    NOT multi-user safe and must be flagged, never presented as secure.
    """
    bind_host = (host if host is not None else __import__("os").environ.get("HARNESS_PY_HOST") or "").strip()
    public_bind = bool(bind_host) and bind_host not in _LOOPBACK_HOSTS
    has_secret = _operator_secret_configured()
    exposed = public_bind and not has_secret
    warning: Optional[str] = None
    if exposed:
        warning = (
            f"Runtime bound to non-loopback host {bind_host!r} without a configured "
            "operator secret (HARNESS_RUNTIME_OPERATOR_TOKEN, CRON_SECRET or "
            "HARNESS_AUTH_SECRET). This app is single-user local and has NO authentication or "
            "tenancy isolation — userId/scopeId are self-asserted labels. Do not expose "
            "it to a network. Set one of those secrets and place it behind an authenticated, "
            "single-operator boundary, or bind loopback."
        )
    elif public_bind:
        warning = (
            f"Runtime bound to non-loopback host {bind_host!r}. Mutations require the "
            "operator secret, but the Python runtime itself has NO authentication and NO "
            "tenancy isolation: userId/scopeId are self-asserted labels and reads are not "
            "identity-scoped. It must remain a single-operator deployment behind the "
            "authenticated front door (HARNESS_AUTH) or an equivalent boundary."
        )
    return {
        "host": bind_host or None,
        "loopback": not public_bind,
        "operatorSecretConfigured": has_secret,
        "multiUserSafe": False,
        "exposed": exposed,
        "warning": warning,
    }


def _truthy_flag(value: Optional[str]) -> Optional[bool]:
    if value is None:
        return None
    v = value.strip().lower()
    if v in ("1", "true", "yes", "on", "required", "enable", "enabled"):
        return True
    if v in ("0", "false", "no", "off", "none", "disabled"):
        return False
    return None


def _front_door_auth() -> dict[str, Any]:
    """The Next.js front door's auth posture (mirrors `src/lib/auth/config.ts`).

    The Python runtime is still reached only by the front door over loopback /
    the operator token; this reports whether the FRONT DOOR enforces a signed-in
    user, so `/health` is honest end-to-end. It reads the same signals as the TS
    resolver so the two cannot disagree.
    """
    import os
    from .security.identity import front_door_requires_auth

    explicit = _truthy_flag(os.environ.get("HARNESS_AUTH"))
    secret = os.environ.get("HARNESS_AUTH_SECRET")
    secret_configured = bool(secret) and secret != _OPERATOR_SECRET_PLACEHOLDER and len(secret) >= 16
    # ONE decision, shared with the tenant requirement (`multi_tenant_required`)
    # so the boot log and the enforcement can never disagree.
    required = front_door_requires_auth()
    if explicit is not None:
        source = "explicit-on" if explicit else "explicit-off"
    else:
        source = "auto-public" if required else "auto-local"
    return {
        "required": required,
        "source": source,
        "secretConfigured": secret_configured,
        "misconfigured": required and not secret_configured,
    }


def _multi_tenant_required() -> bool:
    try:
        from .security.identity import multi_tenant_required

        return multi_tenant_required()
    except Exception:  # noqa: BLE001 - security hot path must never break /health
        return False


def identity_boundary(host: Optional[str] = None) -> dict[str, Any]:
    """A machine-readable statement of what is and is not protected.

    Returned in `/health` so a deployment can observe, without reading the docs,
    that the app is single-user by default and whether the FRONT DOOR enforces a
    signed-in user. When the front door requires authentication it says so; when
    it does not, the app must never be presented as multi-user secure.
    """
    front_door = _front_door_auth()
    authenticated = bool(front_door["required"])
    boundary: dict[str, Any] = {
        # True only when the front door actually enforces a signed-in user; the
        # default (zero-config local) is False, and the app says so.
        "authentication": authenticated,
        "operatorAuthorization": "transport/token",
        "tenancy": "per-user-scope" if authenticated else "single-user-local",
        "scopeFiltering": "session-scoped" if authenticated else "caller-supplied-labels",
        "multiUserSafe": authenticated,
        "multiTenant": _multi_tenant_required(),
        "frontDoorAuth": front_door,
        "notes": IDENTITY_BOUNDARY,
    }
    boundary["exposure"] = deployment_exposure(host)
    return boundary


def deployment_guard(host: Optional[str] = None) -> dict[str, Any]:
    """The END-TO-END posture for the startup log.

    The Python runtime's own bind guard knows only its half: a public bind with
    a configured operator secret carries no `exposed` flag even when the FRONT
    DOOR is explicitly wide open (`HARNESS_AUTH=off`), and a required-but-
    misconfigured front door (no signing secret → every request 503s) is not a
    Python-side concept either. This composes both so a deployment that is
    reachable without a login — or that cannot log anyone in — is named at boot,
    not discovered later.

    `warnings` are unsafe configurations; `notices` are informational (a public
    bind behind an authenticated front door is a legitimate single-operator
    deployment, per `docs/DEPLOYMENT.md`).
    """
    front_door = _front_door_auth()
    exposure = deployment_exposure(host)
    warnings: list[str] = []
    notices: list[str] = []

    if exposure.get("exposed"):
        warnings.append(str(exposure["warning"]))
    elif exposure.get("warning"):
        notices.append(str(exposure["warning"]))

    if not exposure["loopback"] and not front_door["required"]:
        warnings.append(
            "front-door authentication is OFF "
            f"(source={front_door['source']}) while the app is bound beyond loopback: "
            "every page and API is reachable without a login. Set HARNESS_AUTH=required "
            "with HARNESS_AUTH_SECRET, or bind loopback."
        )
    if front_door["required"] and front_door["misconfigured"]:
        warnings.append(
            "front-door authentication is REQUIRED but HARNESS_AUTH_SECRET is missing or "
            "too short: every request will fail closed (503 AUTH_MISCONFIGURED)."
        )

    return {
        "host": exposure["host"],
        "loopback": exposure["loopback"],
        "frontDoorAuth": front_door,
        "multiUserSafe": bool(front_door["required"]),
        "secure": not warnings,
        "warnings": warnings,
        "notices": notices,
    }


def _valid_operator_token(request: Request) -> bool:
    """Validate the runtime secret WITHOUT ever logging or echoing it.

    Accepts (in order) `HARNESS_RUNTIME_OPERATOR_TOKEN`, `CRON_SECRET` and
    `HARNESS_AUTH_SECRET`, so a self-hosted always-on host can use the token the
    desktop stored in its vault instead of a service-file secret. Comparison is
    constant-time per candidate, and the header/bearer value is never echoed.
    """
    import hmac

    secrets = _operator_secrets()
    if not secrets:
        return False
    provided = request.headers.get("x-harness-operator") or ""
    auth = request.headers.get("authorization") or ""
    bearer = auth[7:] if auth.startswith("Bearer ") else ""
    for candidate in (provided, bearer):
        if not candidate:
            continue
        for secret in secrets:
            if hmac.compare_digest(candidate, secret):
                return True
    return False


def require_operator(request: Request) -> bool:
    """FastAPI dependency: prove the caller MAY set the operator flag.

    Proof is transport/token only — NEVER a caller-supplied JSON boolean:
    the request must originate from the loopback interface (the Next.js front
    door or a local operator) OR present the runtime secret in
    `X-Harness-Operator` / a Bearer token.

    A memory/skill mutation endpoint reads the body `operator` flag only AFTER
    this dependency passes, so a directly reachable Python runtime cannot be
    handed an operator decision by spoofing `{"operator": true}`; a remote
    caller without the secret is refused before the body is considered.
    """
    if _is_loopback(request) or _valid_operator_token(request):
        return True
    raise HTTPException(
        status_code=403,
        detail="this operation requires an authorized operator (loopback or runtime secret)",
    )


def require_mcp_operator(request: Request) -> None:
    """FastAPI dependency: authorize an MCP mutation by transport or token.

    Loopback is trusted (zero-config local use keeps working). A remote caller
    must present the runtime secret as `X-Harness-Operator` (or a Bearer token).
    The body is never consulted, so `{"operator": true}` cannot authorize.
    """
    if _is_loopback(request) or _valid_operator_token(request):
        return
    raise HTTPException(
        status_code=403,
        detail="MCP configuration requires an authorized operator (loopback or runtime secret)",
    )


# ── Shared route helpers ─────────────────────────────────────────────────────
# Small helpers used by more than one route group, so a router can reach them
# without importing `main` (which would be circular).


def actor_for(operator: bool = False, actor_id: str = "local"):
    """Resolve the Actor for a request. Operator proof is transport/token, so a
    caller only sets `operator=True` after `require_operator` has passed."""
    from .skills.permissions import Actor, OPERATOR_ACTOR

    return OPERATOR_ACTOR if operator else Actor(id=actor_id)


def require_identity(request: Request):
    """FastAPI dependency: a verified identity (header JWT / operator). Refuses
    anonymous callers in multi-tenant mode. See `security.identity`."""
    from .security.identity import require_identity as _require

    return _require(request)


def identity_for(request: Request):
    """The caller's resolved (possibly anonymous) identity, never raising."""
    from .security.identity import resolve_identity

    return resolve_identity(request)


def memory_available() -> bool:
    """True when the memory database is readable and not corrupt.

    A corrupt database must fail HONESTLY ("memory unavailable") rather than
    answer a recall/write with wrong data. Cheap enough for the mutation/read
    paths that guard on it.
    """
    try:
        store = service.memory_store
        return bool(store.db.integrity_ok())
    except Exception:  # noqa: BLE001 - unreadable memory is unavailable memory
        return False


__all__ = [
    "IDENTITY_BOUNDARY",
    "actor_for",
    "deployment_exposure",
    "deployment_guard",
    "identity_boundary",
    "identity_for",
    "memory_available",
    "require_identity",
    "require_mcp_operator",
    "require_operator",
    "peek_service",
    "service",
]
