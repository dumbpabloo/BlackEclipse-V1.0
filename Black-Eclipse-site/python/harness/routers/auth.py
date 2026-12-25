"""Local authentication routes (``/auth/*``) matching the retired Next.js
handlers in ``src/lib/auth/handlers.ts``.

The auth database is the app's own ``.black-eclipse/auth.db`` (overridable via
``HARNESS_AUTH_DB``), separate from JDdS and agent memory. Passwords use the
same ``scrypt$N$salt$hash`` format, sessions use HS256 JWTs in the
``eclipse_session`` cookie, and sessions are stored server-side by token hash.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, unquote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter(tags=["auth"])

COOKIE_NAME = "eclipse_session"
SESSION_TTL_SECONDS = 60 * 60 * 24 * 7
SCRYPT_N = 16384
SCRYPT_KEYLEN = 64
SECRET_PLACEHOLDER = "change-me-to-a-random-secret"
DUMMY_HASH = f"scrypt${SCRYPT_N}${'0' * 32}${'0' * (SCRYPT_KEYLEN * 2)}"
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}


def _now_iso() -> str:
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def _parse_iso(value: str) -> datetime:
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed
    except Exception:
        return datetime.fromtimestamp(0, tz=timezone.utc)


def _now_ms() -> int:
    return int(time.time() * 1000)


# -- config (mirrors src/lib/auth/config.ts) --------------------------------


def _truthy(value: Optional[str]) -> Optional[bool]:
    if value is None:
        return None
    v = value.strip().lower()
    if v in {"1", "true", "yes", "on", "required", "enable", "enabled"}:
        return True
    if v in {"0", "false", "no", "off", "none", "disabled"}:
        return False
    return None


def _auth_config() -> dict[str, Any]:
    explicit = _truthy(os.environ.get("HARNESS_AUTH"))
    bind_host = (os.environ.get("HOST") or "").strip().lower()
    public_bind = bool(bind_host) and bind_host not in _LOOPBACK_HOSTS
    production = os.environ.get("NODE_ENV") == "production"
    secret = os.environ.get("HARNESS_AUTH_SECRET") or ""
    secret_configured = bool(secret) and secret != SECRET_PLACEHOLDER
    operator_configured = bool(os.environ.get("CRON_SECRET")) and (
        os.environ.get("CRON_SECRET") != SECRET_PLACEHOLDER
    )
    if explicit is True:
        required = True
    elif explicit is False:
        required = False
    elif public_bind or production:
        required = True
    else:
        required = False
    return {
        "required": required,
        "secretConfigured": secret_configured,
        "operatorSecretConfigured": operator_configured,
    }


def _signing_key() -> Optional[bytes]:
    secret = os.environ.get("HARNESS_AUTH_SECRET") or ""
    if not secret or secret == SECRET_PLACEHOLDER or len(secret) < 16:
        return None
    return secret.encode("utf-8")


# -- password / JWT ---------------------------------------------------------


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=8, p=1, dklen=SCRYPT_KEYLEN
    )
    return f"scrypt${SCRYPT_N}${salt.hex()}${derived.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n_str, salt_hex, hash_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        n = int(n_str)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=n, r=8, p=1, dklen=len(expected)
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def _sign_session_token(session_id: str) -> str:
    key = _signing_key()
    if key is None:
        raise ValueError("no signing secret")
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {"sid": session_id, "iat": now, "exp": now + SESSION_TTL_SECONDS}
    head = _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    body = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{head}.{body}".encode("ascii")
    sig = hmac.new(key, signing_input, hashlib.sha256).digest()
    return f"{head}.{body}.{_b64url(sig)}"


def _verify_session_token(token: str) -> Optional[str]:
    key = _signing_key()
    if key is None:
        return None
    try:
        head, body, sig = token.split(".")
        signing_input = f"{head}.{body}".encode("ascii")
        expected = hmac.new(key, signing_input, hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _b64url_decode(sig)):
            return None
        payload = json.loads(_b64url_decode(body))
        exp = payload.get("exp")
        if isinstance(exp, (int, float)) and int(time.time()) >= int(exp):
            return None
        sid = payload.get("sid")
        return sid if isinstance(sid, str) else None
    except Exception:
        return None


def _read_cookie(cookie_header: Optional[str], name: str = COOKIE_NAME) -> Optional[str]:
    if not cookie_header:
        return None
    for part in cookie_header.split(";"):
        if "=" not in part:
            continue
        key, value = part.split("=", 1)
        if key.strip() == name:
            return unquote(value.strip())
    return None


def _session_cookie(token: str, secure: bool) -> str:
    attrs = [
        f"{COOKIE_NAME}={quote(token, safe='')}",
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        f"Max-Age={SESSION_TTL_SECONDS}",
    ]
    if secure:
        attrs.append("Secure")
    return "; ".join(attrs)


def _cleared_cookie() -> str:
    return f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"


# -- store ------------------------------------------------------------------


def _db_path() -> Path:
    override = os.environ.get("HARNESS_AUTH_DB")
    if override:
        return Path(override)
    base = os.environ.get("BE_DATA_DIR")
    if base:
        return Path(base) / ".black-eclipse" / "auth.db"
    return Path(__file__).resolve().parents[3] / ".black-eclipse" / "auth.db"


_INITIALIZED_AUTH_DBS: set[str] = set()


def _connect() -> sqlite3.Connection:
    path = _db_path()
    key = str(path)
    if key != ":memory:":
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(key, timeout=5)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    if key == ":memory:" or key not in _INITIALIZED_AUTH_DBS:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS AuthUser (
              id         TEXT PRIMARY KEY,
              username   TEXT NOT NULL UNIQUE,
              password   TEXT NOT NULL,
              scope      TEXT NOT NULL,
              role       TEXT NOT NULL DEFAULT 'operator',
              createdAt  TEXT NOT NULL,
              disabled   INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS AuthSession (
              id          TEXT PRIMARY KEY,
              userId      TEXT NOT NULL,
              tokenHash   TEXT NOT NULL,
              createdAt   TEXT NOT NULL,
              expiresAt   TEXT NOT NULL,
              lastSeenAt  TEXT,
              FOREIGN KEY (userId) REFERENCES AuthUser(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_auth_session_user ON AuthSession(userId);
            """
        )
        if key != ":memory:":
            _INITIALIZED_AUTH_DBS.add(key)
    return conn


def _map_user(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "username": row["username"],
        "scope": row["scope"],
        "role": row["role"] or "operator",
        "createdAt": row["createdAt"],
        "disabled": int(row["disabled"] or 0) == 1,
    }


def _user_count(conn: sqlite3.Connection) -> int:
    return int(conn.execute("SELECT COUNT(*) AS n FROM AuthUser").fetchone()["n"])


def _get_user_by_username(conn: sqlite3.Connection, username: str) -> Optional[dict[str, Any]]:
    row = conn.execute("SELECT * FROM AuthUser WHERE username = ?", (username,)).fetchone()
    return _map_user(row) if row else None


def _get_user_by_id(conn: sqlite3.Connection, user_id: str) -> Optional[dict[str, Any]]:
    row = conn.execute("SELECT * FROM AuthUser WHERE id = ?", (user_id,)).fetchone()
    return _map_user(row) if row else None


def _create_user(conn: sqlite3.Connection, username: str, password: str, scope: str = "local") -> dict[str, Any]:
    user_id = f"user_{secrets.token_hex(16)}"
    conn.execute(
        "INSERT INTO AuthUser (id, username, password, scope, role, createdAt, disabled) "
        "VALUES (?, ?, ?, ?, 'operator', ?, 0)",
        (user_id, username, _hash_password(password), scope, _now_iso()),
    )
    conn.commit()
    user = _get_user_by_username(conn, username)
    if user is None:
        raise RuntimeError("user creation failed")
    return user


def _authenticate(conn: sqlite3.Connection, username: str, password: str) -> Optional[dict[str, Any]]:
    row = conn.execute("SELECT * FROM AuthUser WHERE username = ?", (username,)).fetchone()
    if row is None:
        _verify_password(password, DUMMY_HASH)
        return None
    if int(row["disabled"] or 0) == 1:
        return None
    if not _verify_password(password, str(row["password"])):
        return None
    return _map_user(row)


def _create_session(conn: sqlite3.Connection, user_id: str, token_hash: str, ttl: int, session_id: str) -> None:
    created = _now_iso()
    expires = datetime.fromtimestamp(time.time() + ttl, tz=timezone.utc)
    expires_iso = expires.strftime("%Y-%m-%dT%H:%M:%S.") + f"{expires.microsecond // 1000:03d}Z"
    conn.execute(
        "INSERT INTO AuthSession (id, userId, tokenHash, createdAt, expiresAt, lastSeenAt) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (session_id, user_id, token_hash, created, expires_iso, created),
    )
    conn.commit()


def _resolve_session(conn: sqlite3.Connection, session_id: str) -> Optional[dict[str, Any]]:
    row = conn.execute("SELECT * FROM AuthSession WHERE id = ?", (session_id,)).fetchone()
    if row is None:
        return None
    if _parse_iso(str(row["expiresAt"])).timestamp() * 1000 < _now_ms():
        conn.execute("DELETE FROM AuthSession WHERE id = ?", (session_id,))
        conn.commit()
        return None
    last_seen = _now_iso()
    conn.execute("UPDATE AuthSession SET lastSeenAt = ? WHERE id = ?", (last_seen, session_id))
    conn.commit()
    return {
        "id": row["id"],
        "userId": row["userId"],
        "createdAt": row["createdAt"],
        "expiresAt": row["expiresAt"],
        "lastSeenAt": last_seen,
    }


def _auth_context(request: Request, conn: sqlite3.Connection) -> dict[str, Any]:
    anonymous = {"authenticated": False, "user": None, "scope": None, "sessionId": None}
    token = _read_cookie(request.headers.get("cookie"))
    if not token:
        return anonymous
    session_id = _verify_session_token(token)
    if not session_id:
        return anonymous
    session = _resolve_session(conn, session_id)
    if not session:
        return anonymous
    user = _get_user_by_id(conn, session["userId"])
    if not user or user.get("disabled"):
        return anonymous
    return {
        "authenticated": True,
        "user": user,
        "scope": user.get("scope"),
        "sessionId": session_id,
    }


def _json(status: int, body: Any, headers: Optional[dict[str, str]] = None) -> JSONResponse:
    return JSONResponse(status_code=status, content=body, headers=headers)


def _bad(status: int, error: str, code: str) -> JSONResponse:
    return _json(status, {"error": error, "code": code})


async def _credentials(request: Request) -> Optional[dict[str, str]]:
    try:
        body = await request.json()
    except Exception:
        return None
    if not isinstance(body, dict):
        return None
    username = body.get("username") if isinstance(body.get("username"), str) else ""
    password = body.get("password") if isinstance(body.get("password"), str) else ""
    if not username or not password:
        return None
    return {"username": username, "password": password}


def _host_name(request: Request) -> str:
    host = (request.headers.get("host") or "").strip().lower()
    if host.startswith("["):
        return host.split("]", 1)[0] + "]"
    if ":" in host:
        return host.split(":", 1)[0]
    return host


def _is_local_request(request: Request) -> bool:
    client = request.client
    client_host = (client.host if client else "") or ""
    if client_host not in _LOOPBACK_HOSTS and client_host != "testclient":
        return False
    return _host_name(request) in _LOOPBACK_HOSTS | {"blackeclipse"}


def _secure_for(request: Request) -> bool:
    if not _is_local_request(request):
        return True
    forwarded = (request.headers.get("x-forwarded-proto") or "").strip().lower()
    if forwarded:
        return forwarded.split(",")[0].strip() == "https"
    return (request.url.scheme or "http").lower() == "https"


# -- routes -----------------------------------------------------------------


@router.get("/auth/me")
def auth_me(request: Request) -> JSONResponse:
    cfg = _auth_config()
    conn = _connect()
    try:
        ctx = _auth_context(request, conn)
        setup_required = False
        try:
            setup_required = _user_count(conn) == 0
        except Exception:
            setup_required = False
    finally:
        conn.close()
    user = ctx.get("user")
    return _json(
        200,
        {
            "authRequired": cfg["required"],
            "authenticated": ctx["authenticated"],
            "configured": cfg["secretConfigured"] or not cfg["required"],
            "setupRequired": setup_required,
            "user": (
                {"id": user["id"], "username": user["username"], "scope": user["scope"]}
                if user
                else None
            ),
        },
    )


@router.post("/auth/login")
async def auth_login(request: Request) -> JSONResponse:
    creds = await _credentials(request)
    if not creds:
        return _bad(400, "A username and password are required.", "AUTH_BAD_REQUEST")
    if _signing_key() is None:
        return _bad(
            503,
            "Authentication signing secret is not configured (set HARNESS_AUTH_SECRET to at least 16 characters).",
            "AUTH_MISCONFIGURED",
        )
    conn = _connect()
    try:
        user = _authenticate(conn, creds["username"], creds["password"])
        if not user:
            return _bad(401, "Incorrect username or password.", "AUTH_INVALID_CREDENTIALS")
        session_id = f"sess_{secrets.token_hex(16)}"
        token = _sign_session_token(session_id)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        _create_session(conn, user["id"], token_hash, SESSION_TTL_SECONDS, session_id)
    finally:
        conn.close()
    cookie = _session_cookie(token, secure=_secure_for(request))
    return _json(
        200,
        {
            "success": True,
            "user": {"id": user["id"], "username": user["username"], "scope": user["scope"]},
        },
        headers={"set-cookie": cookie},
    )


@router.post("/auth/logout")
def auth_logout(request: Request) -> JSONResponse:
    conn = _connect()
    try:
        ctx = _auth_context(request, conn)
        if ctx.get("sessionId"):
            try:
                conn.execute("DELETE FROM AuthSession WHERE id = ?", (ctx["sessionId"],))
                conn.commit()
            except Exception:
                pass
    finally:
        conn.close()
    return _json(200, {"success": True}, headers={"set-cookie": _cleared_cookie()})


@router.post("/auth/setup")
async def auth_setup(request: Request) -> JSONResponse:
    conn = _connect()
    try:
        if _user_count(conn) > 0:
            return _bad(403, "An account already exists. Sign in instead.", "AUTH_SETUP_CLOSED")
        creds = await _credentials(request)
        if not creds:
            return _bad(400, "A username and password are required.", "AUTH_BAD_REQUEST")
        username = creds["username"].strip()
        if len(username) < 3 or len(username) > 64:
            return _bad(400, "The username must be 3–64 characters.", "AUTH_BAD_USERNAME")
        if len(creds["password"]) < 8:
            return _bad(400, "The password must be at least 8 characters.", "AUTH_WEAK_PASSWORD")
        user = _create_user(conn, username, creds["password"], "local")
    finally:
        conn.close()
    return _json(
        200,
        {
            "success": True,
            "user": {"id": user["id"], "username": user["username"], "scope": user["scope"]},
        },
    )
