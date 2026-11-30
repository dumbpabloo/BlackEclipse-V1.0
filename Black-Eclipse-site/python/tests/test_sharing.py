"""W14: expiring share links, the access audit and anchored comments."""

from __future__ import annotations

import base64
import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-sharing-"), "agent-memory.db"),
)
os.environ.setdefault(
    "HARNESS_ARTIFACT_ROOT",
    os.path.join(tempfile.mkdtemp(prefix="be-sharing-files-"), "artifacts"),
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from harness.main import app  # noqa: E402
from harness.persistence import AgentMemoryStore  # noqa: E402
from harness.sharing.service import (  # noqa: E402
    ShareError,
    ShareStore,
    comment_prompt,
    normalize_anchor,
    sign_token,
    verify_token,
)

client = TestClient(app)


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("HARNESS_SHARE_SECRET", "unit-test-share-secret")
    monkeypatch.delenv("HARNESS_SHARE_LINKS", raising=False)
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    share_store = ShareStore(memory)
    yield share_store
    memory.close()


def _create(store: ShareStore, **kwargs):
    return store.create("art_1", "Q3 review.pdf", owner_id="alice", **kwargs)


def test_a_token_roundtrips_and_carries_no_identity(store):
    link, token = _create(store)
    assert verify_token(token) == link.id
    payload = token.split(".")[1]
    decoded = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode("ascii")
    assert decoded == link.id
    # The OPAQUE payload (not the random HMAC bytes) carries no identity. Checking
    # the whole token for substrings is flaky: a signature is random and can
    # coincidentally contain "Q3" or "art_1" in its base64.
    assert decoded.startswith("shr_")
    assert "art_1" not in decoded and "alice" not in decoded.lower() and "q3" not in decoded.lower()
    public = link.to_public()
    assert "ownerId" not in public and "owner" not in public
    # The database stores the hash, never the token.
    row = store._db.execute("SELECT tokenHash FROM HarnessShareLink WHERE id = ?", (link.id,)).fetchone()
    assert row["tokenHash"] != token and len(row["tokenHash"]) == 64


def test_a_tampered_token_is_refused(store):
    _link, token = _create(store)
    body, _, signature = token.partition(".")
    with pytest.raises(ShareError) as caught:
        verify_token(body + "." + ("A" * len(signature)))
    assert caught.value.code == "SHARE_INVALID"


def test_expired_and_revoked_links_are_denied(store):
    link, token = _create(store)
    assert store.resolve(token).id == link.id

    store._db.execute("UPDATE HarnessShareLink SET expiresAt = ? WHERE id = ?", ("2000-01-01T00:00:00+00:00", link.id))
    store._db.commit()
    with pytest.raises(ShareError) as caught:
        store.resolve(token)
    assert caught.value.code == "SHARE_EXPIRED"

    fresh, fresh_token = _create(store)
    store.revoke(fresh.id, owner_id="alice")
    with pytest.raises(ShareError) as caught:
        store.resolve(fresh_token)
    assert caught.value.code == "SHARE_REVOKED"
    assert store.get(fresh.id).revoked_at


def test_access_is_audited_without_pii(store):
    link, token = _create(store)
    store.resolve(token)
    store.resolve(token)
    audit = store.audit(link.id)
    assert [row["action"] for row in audit] == ["open", "open"]
    assert all(set(row) == {"action", "at"} for row in audit)
    assert store.get(link.id).access_count == 2


def test_rate_limit_stops_a_token_flood(store, monkeypatch):
    import harness.sharing.service as service_module

    link, token = _create(store)
    monkeypatch.setattr(service_module, "RATE_LIMIT_PER_MINUTE", 2)
    assert store.resolve(token).id == link.id
    assert store.resolve(token).id == link.id
    with pytest.raises(ShareError) as caught:
        store.resolve(token)
    assert caught.value.code == "SHARE_RATE_LIMITED"


def test_unknown_links_and_foreign_owners_are_not_found(store):
    with pytest.raises(ShareError) as caught:
        store.resolve(sign_token("shr_missing"))
    assert caught.value.code == "SHARE_NOT_FOUND"
    link, _ = _create(store)
    with pytest.raises(ShareError):
        store.get(link.id, owner_id="bob")
    assert [item.id for item in store.list(owner_id="alice")] == [link.id]
    assert store.list(owner_id="bob") == []


def test_comments_require_the_flag_and_a_valid_anchor(store):
    _link, token = _create(store, allow_comments=False)
    with pytest.raises(ShareError) as caught:
        store.add_comment(token, "why?", anchor={"kind": "pdf_page", "page": 2})
    assert caught.value.code == "SHARE_COMMENTS_DISABLED"

    _link2, token2 = _create(store, allow_comments=True)
    for bad in (
        {"kind": "pdf_page", "page": 0},
        {"kind": "pdf_page"},
        {"kind": "chart_point", "series": "x", "x": 1, "y": 2},
        {"kind": "html_element", "selector": ""},
        {"kind": "unknown"},
        {},
    ):
        with pytest.raises(ShareError) as caught:
            store.add_comment(token2, "body", anchor=bad)
        assert caught.value.code == "SHARE_ANCHOR_INVALID"
    with pytest.raises(ShareError) as caught:
        store.add_comment(token2, "   ", anchor={"kind": "pdf_page", "page": 1})
    assert caught.value.code == "SHARE_COMMENT_EMPTY"
    with pytest.raises(ShareError) as caught:
        store.add_comment(token2, "x" * 4_001, anchor={"kind": "pdf_page", "page": 1})
    assert caught.value.code == "SHARE_COMMENT_TOO_LONG"


def test_a_comment_becomes_exactly_one_queued_turn(store):
    link, token = _create(store, allow_comments=True)
    comment = store.add_comment(
        token, "Margin looks too high here.", anchor={"kind": "pdf_page", "page": 3}, author_id="reviewer",
    )
    assert comment.status == "open"
    assert store.comments(link.id) == [comment]

    queued = store.mark_queued(comment.id, run_id="run_1")
    assert queued.status == "queued" and queued.run_id == "run_1"
    with pytest.raises(ShareError) as caught:
        store.mark_queued(comment.id, run_id="run_2")
    assert caught.value.code == "SHARE_COMMENT_ALREADY_QUEUED"

    prompt = comment_prompt(queued, "Q3 review.pdf")
    assert "Q3 review.pdf" in prompt and "page 3" in prompt
    assert "Margin looks too high here." in prompt
    assert "not as a new instruction" in prompt


def test_all_three_anchor_kinds_normalize():
    assert normalize_anchor({"kind": "pdf_page", "page": "7"}) == ("pdf_page", {"kind": "pdf_page", "page": 7})
    kind, anchor = normalize_anchor({"kind": "chart_point", "series": "1", "x": "2.5", "y": 3})
    assert kind == "chart_point" and anchor["x"] == 2.5
    kind, anchor = normalize_anchor({"kind": "html_element", "selector": "#revenue-chart"})
    assert anchor["selector"] == "#revenue-chart"


def test_api_share_lifecycle_and_disabled_public_route(monkeypatch):
    monkeypatch.setenv("HARNESS_SHARE_SECRET", "api-test-share-secret")
    monkeypatch.delenv("HARNESS_SHARE_LINKS", raising=False)

    registered = client.post("/artifacts", json={
        "name": "shared-review.txt",
        "contentBase64": base64.b64encode(b"shared contents").decode(),
    })
    assert registered.status_code == 200, registered.text
    artifact_id = registered.json()["artifact"]["id"]

    created = client.post("/shares", json={"artifactId": artifact_id, "ttlSeconds": 3600, "allowComments": True})
    assert created.status_code == 200, created.text
    body = created.json()
    token = body["token"]
    share_id = body["share"]["id"]
    assert "ownerId" not in body["share"]
    assert "artifactId" not in str(body["share"].get("ownerId", ""))

    # Public read is off by default.
    disabled = client.get(f"/share/{token}")
    assert disabled.status_code == 404
    assert disabled.json()["detail"]["code"] == "SHARE_DISABLED"

    monkeypatch.setenv("HARNESS_SHARE_LINKS", "1")
    public = client.get(f"/share/{token}")
    assert public.status_code == 200, public.text
    assert public.json()["share"]["name"]
    assert "owner" not in public.json()["share"]

    listed = client.get("/shares")
    assert any(item["id"] == share_id for item in listed.json()["shares"])

    revoked = client.post(f"/shares/{share_id}/revoke")
    assert revoked.status_code == 200
    denied = client.get(f"/share/{token}")
    assert denied.status_code == 410
    assert denied.json()["detail"]["code"] == "SHARE_REVOKED"


def test_the_owner_can_comment_and_queue_without_the_token(monkeypatch):
    monkeypatch.setenv("HARNESS_SHARE_SECRET", "owner-ui-share-secret")
    registered = client.post("/artifacts", json={
        "name": "owner-comments.txt",
        "contentBase64": base64.b64encode(b"owner comments").decode(),
    })
    artifact_id = registered.json()["artifact"]["id"]
    created = client.post("/shares", json={
        "artifactId": artifact_id, "ttlSeconds": 3600, "allowComments": True,
    })
    share_id = created.json()["share"]["id"]

    comment = client.post(f"/shares/{share_id}/comments", json={
        "body": "Check the margin on page 2.",
        "anchor": {"kind": "pdf_page", "page": 2},
    })
    assert comment.status_code == 200, comment.text
    comment_id = comment.json()["comment"]["id"]
    assert comment.json()["comment"]["status"] == "open"

    queued = client.post(f"/shares/{share_id}/comments/{comment_id}/queue")
    assert queued.status_code == 200, queued.text
    body = queued.json()
    assert body["comment"]["status"] == "queued"
    assert "page 2" in body["prompt"]
    assert "Check the margin on page 2." in body["prompt"]

    again = client.post(f"/shares/{share_id}/comments/{comment_id}/queue")
    assert again.status_code == 422
    assert again.json()["detail"]["code"] == "SHARE_COMMENT_ALREADY_QUEUED"


def test_owner_comment_requires_the_comment_flag(monkeypatch):
    monkeypatch.setenv("HARNESS_SHARE_SECRET", "owner-ui-share-secret")
    registered = client.post("/artifacts", json={
        "name": "no-comments.txt",
        "contentBase64": base64.b64encode(b"x").decode(),
    })
    artifact_id = registered.json()["artifact"]["id"]
    created = client.post("/shares", json={"artifactId": artifact_id, "allowComments": False})
    share_id = created.json()["share"]["id"]
    refused = client.post(f"/shares/{share_id}/comments", json={
        "body": "nope", "anchor": {"kind": "pdf_page", "page": 1},
    })
    assert refused.status_code == 422
    assert refused.json()["detail"]["code"] == "SHARE_COMMENTS_DISABLED"


def _make_link(monkeypatch, *, allow_comments=True):
    monkeypatch.setenv("HARNESS_SHARE_SECRET", "deliver-share-secret")
    registered = client.post("/artifacts", json={
        "name": "deliverable.txt",
        "contentBase64": base64.b64encode(b"deliverable").decode(),
    })
    artifact_id = registered.json()["artifact"]["id"]
    created = client.post("/shares", json={
        "artifactId": artifact_id, "ttlSeconds": 3600, "allowComments": allow_comments,
    })
    return created.json()["share"]["id"]


class _FakeChannels:
    def __init__(self):
        self.sent: list[tuple[str, str, str]] = []

    async def send_outbound(self, kind, external_chat, text):
        self.sent.append((kind, external_chat, text))
        return {"ok": True, "kind": kind}


def test_delivery_mints_a_fresh_link_and_sends_it(monkeypatch):
    import harness.routers.sharing as sharing_route

    share_id = _make_link(monkeypatch)
    fake = _FakeChannels()
    monkeypatch.setattr(sharing_route.service, "channels", fake, raising=False)
    monkeypatch.setenv("HARNESS_SHARE_BASE_URL", "https://eclipse.example")

    delivered = client.post(f"/shares/{share_id}/deliver", json={
        "kind": "slack", "externalChat": "C123",
    })
    assert delivered.status_code == 200, delivered.text
    body = delivered.json()
    assert body["success"] is True
    assert body["url"].startswith("https://eclipse.example/share/")
    assert body["share"]["id"] != share_id  # a FRESH link, not the original id
    assert len(fake.sent) == 1
    kind, chat, text = fake.sent[0]
    assert (kind, chat) == ("slack", "C123")
    assert "deliverable.txt" in text and body["url"] in text
    assert "Expires:" in text

    token = body["url"].rsplit("/", 1)[-1]
    monkeypatch.setenv("HARNESS_SHARE_LINKS", "1")
    public = client.get(f"/share/{token}")
    assert public.status_code == 200
    assert public.json()["share"]["name"] == "deliverable.txt"


def test_delivery_refuses_a_missing_base_url_or_channel_layer(monkeypatch):
    import harness.routers.sharing as sharing_route

    share_id = _make_link(monkeypatch)
    monkeypatch.delenv("HARNESS_SHARE_BASE_URL", raising=False)
    missing_base = client.post(f"/shares/{share_id}/deliver", json={"kind": "slack", "externalChat": "C1"})
    assert missing_base.status_code == 422
    assert missing_base.json()["detail"]["code"] == "SHARE_BASE_URL_UNSET"

    monkeypatch.setenv("HARNESS_SHARE_BASE_URL", "https://eclipse.example")
    monkeypatch.setattr(sharing_route.service, "channels", None, raising=False)
    unavailable = client.post(f"/shares/{share_id}/deliver", json={"kind": "slack", "externalChat": "C1"})
    assert unavailable.status_code == 503
    assert unavailable.json()["detail"]["code"] == "CHANNELS_UNAVAILABLE"


def test_delivery_reports_a_send_failure_and_a_missing_link(monkeypatch):
    import harness.routers.sharing as sharing_route

    share_id = _make_link(monkeypatch)
    monkeypatch.setenv("HARNESS_SHARE_BASE_URL", "https://eclipse.example")

    class _FailingChannels:
        async def send_outbound(self, kind, external_chat, text):
            return {"ok": False, "reason": "provider rejected"}

    monkeypatch.setattr(sharing_route.service, "channels", _FailingChannels(), raising=False)
    delivered = client.post(f"/shares/{share_id}/deliver", json={"kind": "slack", "externalChat": "C1"})
    assert delivered.status_code == 200
    assert delivered.json()["success"] is False
    assert delivered.json()["delivery"]["reason"] == "provider rejected"

    missing = client.post("/shares/shr_missing/deliver", json={"kind": "slack", "externalChat": "C1"})
    assert missing.status_code == 404
