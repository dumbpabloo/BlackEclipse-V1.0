"""C12: the non-loopback gate for public share links."""

from __future__ import annotations

import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-share-access-"), "agent-memory.db"),
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import harness.sharing.access as access  # noqa: E402
from harness.main import app  # noqa: E402
from harness.sharing.access import (  # noqa: E402
    ShareAccessError,
    allowed_hosts,
    authorize_public_share,
)

client = TestClient(app)


class _Client:
    def __init__(self, host):
        self.host = host


class _Request:
    def __init__(self, peer, host_header=""):
        self.client = _Client(peer)
        self.headers = {"host": host_header} if host_header else {}


class _Identity:
    def __init__(self, user_id):
        self.user_id = user_id


def _resolve(user_id):
    return lambda request: _Identity(user_id)


def test_loopback_is_always_allowed_and_needs_no_config():
    authorize_public_share(_Request("127.0.0.1"), allowed=set(), resolve_identity=_resolve(None))
    authorize_public_share(_Request("::1", "[::1]:9000"), allowed=set(), resolve_identity=_resolve(None))
    authorize_public_share(_Request("testclient"), allowed=set(), resolve_identity=_resolve(None))


def test_beyond_loopback_denies_by_default_without_an_allowlist():
    with pytest.raises(ShareAccessError) as caught:
        authorize_public_share(_Request("203.0.113.7", "app.example"), allowed=set(), resolve_identity=_resolve("u1"))
    assert caught.value.code == "SHARE_HOST_NOT_ALLOWED"
    assert caught.value.status == 403
    assert "loopback-only" in caught.value.message


def test_an_unknown_host_is_refused_even_with_an_allowlist():
    allowed = allowed_hosts("app.example, shares.example:8443")
    assert allowed == {"app.example", "shares.example"}
    with pytest.raises(ShareAccessError) as caught:
        authorize_public_share(
            _Request("203.0.113.7", "evil.example"), allowed=allowed, resolve_identity=_resolve("u1"),
        )
    assert caught.value.code == "SHARE_HOST_NOT_ALLOWED"
    with pytest.raises(ShareAccessError):
        authorize_public_share(_Request("203.0.113.7", ""), allowed=allowed, resolve_identity=_resolve("u1"))


def test_an_allowlisted_host_still_requires_an_identity():
    allowed = allowed_hosts("app.example")
    with pytest.raises(ShareAccessError) as caught:
        authorize_public_share(
            _Request("203.0.113.7", "app.example:443"), allowed=allowed, resolve_identity=_resolve(None),
        )
    assert caught.value.code == "SHARE_AUTH_REQUIRED"
    assert caught.value.status == 401

    authorize_public_share(
        _Request("203.0.113.7", "app.example:443"), allowed=allowed, resolve_identity=_resolve("user-1"),
    )


def test_an_identity_failure_is_a_refusal_not_a_pass():
    def _explode(request):
        raise RuntimeError("identity service down")

    with pytest.raises(ShareAccessError) as caught:
        authorize_public_share(
            _Request("203.0.113.7", "app.example"), allowed={"app.example"}, resolve_identity=_explode,
        )
    assert caught.value.code == "SHARE_AUTH_REQUIRED"


def test_the_route_refuses_a_non_loopback_host_without_identity(monkeypatch):
    monkeypatch.setenv("HARNESS_SHARE_ALLOWED_HOSTS", "app.example")
    monkeypatch.setenv("HARNESS_SHARE_LINKS", "1")
    monkeypatch.setattr(access, "_client_host", lambda request: "203.0.113.7")
    response = client.get("/share/v1.abc.def", headers={"host": "app.example"})
    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "SHARE_AUTH_REQUIRED"

    # A host outside the allowlist is refused before any token work.
    response = client.get("/share/v1.abc.def", headers={"host": "evil.example"})
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "SHARE_HOST_NOT_ALLOWED"
