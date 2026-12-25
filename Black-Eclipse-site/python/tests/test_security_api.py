"""The `/security/*` operator route seam."""

from __future__ import annotations

import os
import tempfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-sec-api-"), "agent-memory.db"),
)

from harness.security.gateway import SecurityGateway
from harness.security.models import PolicyProfile


class _StubService:
    def __init__(self):
        from harness.persistence import AgentMemoryStore
        from harness.mcp.approvals import ApprovalStore

        store = AgentMemoryStore(os.path.join(tempfile.mkdtemp(prefix="be-sec-api-db-"), "agent-memory.db"))
        self.store = store
        self.approvals = ApprovalStore(store)
        self.security = SecurityGateway(store=store, approvals=self.approvals, profile=PolicyProfile.DEVELOPER)


@pytest.fixture()
def client(monkeypatch):
    from harness.routers import security as security_router

    stub = _StubService()
    monkeypatch.setattr(security_router, "service", stub, raising=False)
    app = FastAPI()
    app.include_router(security_router.router)
    return TestClient(app), stub


def test_status(client):
    c, _ = client
    resp = c.get("/security/status")
    assert resp.status_code == 200
    assert resp.json()["profile"] == "developer"


def test_check_request_dry_run(client):
    c, _ = client
    resp = c.post("/security/check", json={"action": "filesystem.read", "resource": "a.py"})
    assert resp.status_code == 200
    assert resp.json()["decision"]["decision"] == "allow"


def test_check_hard_deny(client):
    c, _ = client
    resp = c.post("/security/check", json={"action": "filesystem.read", "resource": "/root/.ssh/id_rsa"})
    assert resp.json()["decision"]["decision"] == "deny"


def test_network_check(client):
    c, _ = client
    assert c.post("/security/network/check", json={"url": "https://api.github.com/x"}).json()["decision"]["decision"] == "allow"
    assert c.post("/security/network/check", json={"url": "http://169.254.169.254/"}).json()["decision"]["decision"] == "deny"


def test_capability_issue_and_revoke(client):
    c, _ = client
    resp = c.post("/security/capabilities", json={
        "subject": "agent", "action": "filesystem.delete", "resource": "build/**", "ttlSeconds": 60,
    })
    assert resp.status_code == 200
    cap_id = resp.json()["capability"]["id"]
    assert c.get("/security/capabilities").json()["capabilities"]
    assert c.post(f"/security/capabilities/{cap_id}/revoke").status_code == 200
    assert c.post("/security/capabilities/nope/revoke").status_code == 404


def test_policy_reload_valid_and_invalid(client):
    c, _ = client
    good = c.post("/security/policy/reload", json={"policy": {"project": {"defaults": {"filesystem": "deny"}}}})
    assert good.status_code == 200
    bad = c.post("/security/policy/reload", json={"policy": {"project": {"rules": [{"action": "x", "verdict": "bogus"}]}}})
    assert bad.status_code == 400


def test_approval_flow_via_api(client):
    c, stub = client
    # Trigger an approval-required decision then decide it through the route.
    decision = stub.security.authorize(
        __import__("harness.security.models", fromlist=["AuthorizationRequest"]).AuthorizationRequest(
            action="filesystem.delete", resource="src/a.py",
        )
    )
    assert decision.decision.value == "approval_required"
    listed = c.get("/security/approvals").json()["approvals"]
    assert any(a["id"] == decision.approval_id for a in listed)
    resp = c.post(f"/security/approvals/{decision.approval_id}/decide", json={"approve": True})
    assert resp.status_code == 200


def test_audit_and_verify(client):
    c, stub = client
    stub.security.authorize(
        __import__("harness.security.models", fromlist=["AuthorizationRequest"]).AuthorizationRequest(
            action="filesystem.read", resource="a.py",
        )
    )
    audit = c.get("/security/audit").json()["events"]
    assert audit
    verify = c.get("/security/audit/verify").json()
    assert verify["valid"] is True


def test_mutating_routes_require_auth():
    """Guard against new mutating endpoints shipping without an auth check."""
    import ast
    import pathlib

    root = pathlib.Path(__file__).resolve().parents[1] / "harness"
    files = [root / "main.py"] + sorted((root / "routers").glob("*.py"))
    mut_methods = {"post", "put", "patch", "delete"}
    auth_tokens = (
        "require_operator",
        "require_mcp_operator",
        "require_identity",
        "require_tenant",
        "X-Job-Token",
        "verify_job_token",
        "verify_hmac",
    )
    allowlist = {
        ("POST", "/auth/login"),
        ("POST", "/auth/logout"),
        ("POST", "/auth/setup"),
        ("POST", "/automations/webhook/{automation_id}"),
        ("POST", "/webhook/{kind}"),
        ("POST", "/plugins/{plugin_id}/webhook/{webhook_id}"),
        ("POST", "/share/{token}/comments"),
    }
    unauth = []
    for f in files:
        src = f.read_text(encoding="utf-8")
        tree = ast.parse(src, str(f))
        router_guarded = False
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name) and t.id == "router":
                        seg = ast.get_source_segment(src, node) or ""
                        if any(tok in seg for tok in auth_tokens):
                            router_guarded = True
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for dec in node.decorator_list:
                    if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                        if dec.func.attr in mut_methods and dec.args and isinstance(dec.args[0], ast.Constant):
                            method = dec.func.attr.upper()
                            path = str(dec.args[0].value)
                            if (method, path) in allowlist or router_guarded:
                                continue
                            src_seg = ast.get_source_segment(src, node) or ""
                            if not any(tok in src_seg for tok in auth_tokens):
                                unauth.append(f"{f.relative_to(root).as_posix()}:{node.lineno} {method} {path}")
    assert not unauth, "Unauthenticated mutating routes found:\n" + "\n".join(unauth)


def test_auth_rejects_spoofed_host_and_missing_secret(monkeypatch):
    from types import SimpleNamespace
    from harness.routers import auth as auth_router

    # Spoofed Host: localhost from a remote client IP must NOT be treated as local.
    spoofed = SimpleNamespace(
        client=SimpleNamespace(host="203.0.113.10"),
        headers={"host": "localhost:8767"},
        url=SimpleNamespace(scheme="http"),
    )
    assert auth_router._is_local_request(spoofed) is False
    assert auth_router._secure_for(spoofed) is True

    real_local = SimpleNamespace(
        client=SimpleNamespace(host="127.0.0.1"),
        headers={"host": "127.0.0.1:8767"},
        url=SimpleNamespace(scheme="http"),
    )
    assert auth_router._is_local_request(real_local) is True
    assert auth_router._secure_for(real_local) is False

    # Missing/short signing secret must return 503 instead of raising ValueError (500).
    import json

    monkeypatch.delenv("HARNESS_AUTH_SECRET", raising=False)

    async def _return_creds():
        return {"username": "admin", "password": "password123"}

    fake_req = SimpleNamespace(
        client=SimpleNamespace(host="127.0.0.1"),
        headers={"host": "127.0.0.1:8767", "content-type": "application/json"},
        url=SimpleNamespace(scheme="http"),
        json=_return_creds,
    )
    coro = auth_router.auth_login(fake_req)
    try:
        coro.send(None)
        pytest.fail("auth_login yielded unexpectedly when signing secret is missing")
    except StopIteration as stop:
        resp = stop.value
    assert resp.status_code == 503
    assert json.loads(resp.body.decode("utf-8")).get("code") == "AUTH_MISCONFIGURED"


def test_channels_refuse_plaintext_when_vault_unavailable():
    from types import SimpleNamespace
    from harness.channels.secrets import SecretUnavailable
    from harness.channels.service import ChannelService

    class _UnavailableBox:
        available = False
        reason = "cryptography missing"

    svc = object.__new__(ChannelService)
    svc.store = SimpleNamespace(get_config=lambda _k: None)
    svc.secretbox = _UnavailableBox()
    with pytest.raises(SecretUnavailable):
        svc.configure("telegram", enabled=True, config={"botToken": "secret-token"})

