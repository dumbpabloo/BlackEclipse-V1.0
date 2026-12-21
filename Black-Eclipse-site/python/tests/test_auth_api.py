"""Auth endpoints move to Python behind the Rust front door parity rule."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient


def test_auth_setup_login_me_logout(monkeypatch):
    tmp = tempfile.mkdtemp(prefix="be-auth-")
    monkeypatch.setenv("HARNESS_AUTH_DB", str(Path(tmp) / "auth.db"))
    monkeypatch.setenv("HARNESS_AUTH", "required")
    monkeypatch.setenv("HARNESS_AUTH_SECRET", "s" * 32)
    monkeypatch.delenv("HOST", raising=False)
    monkeypatch.delenv("NODE_ENV", raising=False)

    import importlib

    from harness.routers import auth as auth_module

    importlib.reload(auth_module)

    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(auth_module.router)

    with TestClient(app, base_url="https://testserver") as client:
        me = client.get("/auth/me")
        assert me.status_code == 200
        body = me.json()
        assert body["authRequired"] is True
        assert body["authenticated"] is False
        assert body["setupRequired"] is True
        assert body["configured"] is True

        setup = client.post("/auth/setup", json={"username": "trader", "password": "password123"})
        assert setup.status_code == 200
        assert setup.json()["user"]["username"] == "trader"
        assert setup.json()["user"]["scope"] == "local"

        again = client.post("/auth/setup", json={"username": "other", "password": "password123"})
        assert again.status_code == 403
        assert again.json()["code"] == "AUTH_SETUP_CLOSED"

        bad = client.post("/auth/login", json={"username": "trader", "password": "wrong-pass"})
        assert bad.status_code == 401
        assert bad.json()["code"] == "AUTH_INVALID_CREDENTIALS"

        login = client.post("/auth/login", json={"username": "trader", "password": "password123"})
        assert login.status_code == 200
        assert login.json()["success"] is True
        assert "eclipse_session=" in login.headers.get("set-cookie", "")

        me2 = client.get("/auth/me")
        assert me2.json()["authenticated"] is True
        assert me2.json()["setupRequired"] is False
        assert me2.json()["user"]["username"] == "trader"

        logout = client.post("/auth/logout")
        assert logout.status_code == 200
        assert logout.json()["success"] is True
        assert "Max-Age=0" in logout.headers.get("set-cookie", "")

        me3 = client.get("/auth/me")
        assert me3.json()["authenticated"] is False
