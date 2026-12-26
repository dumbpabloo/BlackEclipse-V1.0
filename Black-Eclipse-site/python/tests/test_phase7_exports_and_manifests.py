"""Phase 7 tests: Anonymized research dataset exports (CSV/JSON/Schema,
secret redaction, stable hashing, public-structure-only) and read-only local
SKILL.md manifests for external agents.
"""

from __future__ import annotations

import json

import pytest

from harness.paper.store import PaperLedger
from harness.sharing.research_export import (
    dataset_schema,
    export_bundle_to_dir,
    export_dataset,
    export_dataset_csv,
    list_datasets,
    redact_secrets,
)
from harness.skills.external_manifests import (
    get_external_manifest,
    list_external_manifests,
)
from harness.trading_team.reputation import BotReputationStore


def test_redact_secrets_scrubs_nested_sensitive_keys():
    dirty = {
        "email": "user@example.com",
        "nested": {"api_key": "sk-secret", "authToken": "tok_123", "safe": "ok"},
        "list": [{"walletAddress": "0x123", "score": 4.2}],
    }
    clean = redact_secrets(dirty)
    assert clean["email"] == "[REDACTED]"
    assert clean["nested"]["api_key"] == "[REDACTED]"
    assert clean["nested"]["authToken"] == "[REDACTED]"
    assert clean["nested"]["safe"] == "ok"
    assert clean["list"][0]["walletAddress"] == "[REDACTED]"
    assert clean["list"][0]["score"] == 4.2


def test_export_dataset_anonymization_public_structure_and_bundle(tmp_path):
    db_path = str(tmp_path / "research.db")
    ledger = PaperLedger(db_path)
    acct = ledger.create_account(name="My Private Fund", initial_cash=50_000.0)
    aid = acct["accountId"]
    ledger.submit_order(aid, symbol="AAPL", side="buy", quantity=10, price=200.0)

    rep = BotReputationStore(db_path)
    rep.grant(
        "bot_secret_name",
        15,
        "signal_verified",
        source_type="signal",
        source_id="s1",
        metadata={"email": "leak@test.com", "api_key": "sk-999", "note": "good"},
    )

    # Default anonymized export hashes accountId and name
    anon = export_dataset("paper_accounts", db_path=db_path, anonymize=True)
    assert anon["count"] == 1
    row = anon["rows"][0]
    assert row["accountId"].startswith("anon_")
    assert row["accountId"] != aid
    assert "accountIdHash" in row
    assert row["name"].startswith("acct_")
    assert "My Private Fund" not in row["name"]

    # Secret redaction in bot_contributions metadataJson
    contrib = export_dataset("bot_contributions", db_path=db_path, anonymize=True)
    meta = json.loads(contrib["rows"][0]["metadataJson"])
    assert meta["email"] == "[REDACTED]"
    assert meta["api_key"] == "[REDACTED]"
    assert meta["note"] == "good"

    # public_structure_only hashes free-text columns like reason
    struct_only = export_dataset(
        "bot_contributions", db_path=db_path, anonymize=True, public_structure_only=True
    )
    assert struct_only["rows"][0]["reason"].startswith("sha256:")

    # CSV export & JSON schema
    csv_text = export_dataset_csv("paper_fills", db_path=db_path)
    assert "symbol" in csv_text and "AAPL" in csv_text
    schema = dataset_schema("paper_fills", db_path=db_path)
    assert schema["title"] == "paper_fills"
    assert "symbol" in schema["properties"]

    # Full bundle directory export
    bundle_dir = tmp_path / "bundle"
    manifest = export_bundle_to_dir(
        bundle_dir, db_path=db_path, datasets=["paper_accounts", "paper_fills"]
    )
    assert (bundle_dir / "paper_accounts.csv").exists()
    assert (bundle_dir / "schemas" / "paper_fills.schema.json").exists()
    assert manifest["datasets"]["paper_fills"]["count"] == 1
    assert len(list_datasets()) >= 10


def test_external_skill_manifests_are_read_only_and_never_expose_live_broker():
    manifests = list_external_manifests()
    names = {m["name"] for m in manifests}
    assert {"eclipse-overview", "paper-portfolio", "quant-shootout", "polymarket-data", "research-export"}.issubset(names)

    overview = get_external_manifest("SKILL.md")
    assert overview is not None
    assert overview["name"] == "eclipse-overview"
    assert overview["readOnly"] is True
    assert overview["liveBrokerAccess"] is False
    assert "paper-portfolio" in overview["content"]

    assert get_external_manifest("nonexistent-skill") is None
