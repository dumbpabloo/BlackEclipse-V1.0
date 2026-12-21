"""Phase 3 tests: transfer-pair detection, OCR draft intake, recurring entries, ledger graph nodes."""

from __future__ import annotations

import pytest
from harness.ledger.intake import (
    detect_transfer_pairs,
    draft_from_extracted_document,
    generate_recurring_entries,
)


def test_detect_transfer_pairs_matches_unique_opposite_sign():
    rows = [
        {"id": "r1", "account_code": "1010", "date": "2026-03-01", "amount": "-2500.00"},
        {"id": "r2", "account_code": "1020", "date": "2026-03-02", "amount": "2500.00"},
        {"id": "r3", "account_code": "1010", "date": "2026-03-05", "amount": "-99.00"},
    ]
    res = detect_transfer_pairs(rows, window_days=3)
    assert res["pairCount"] == 1
    assert res["ambiguousCount"] == 0
    pair = res["pairs"][0]
    assert pair["fromAccount"] == "1010"
    assert pair["toAccount"] == "1020"
    assert pair["amount"] == "2500.00000000"
    assert pair["entry"]["lines"] == [
        {"account_code": "1020", "debit": "2500.00000000"},
        {"account_code": "1010", "credit": "2500.00000000"},
    ]


def test_detect_transfer_pairs_flags_ambiguity_instead_of_guessing():
    rows = [
        {"id": "o1", "account_code": "1010", "date": "2026-03-01", "amount": "-100.00"},
        {"id": "i1", "account_code": "1020", "date": "2026-03-01", "amount": "100.00"},
        {"id": "i2", "account_code": "1030", "date": "2026-03-02", "amount": "100.00"},
    ]
    res = detect_transfer_pairs(rows, window_days=3)
    assert res["pairCount"] == 0
    assert res["ambiguousCount"] == 1


def test_draft_from_extracted_document_builds_balanced_tax_entry():
    draft = draft_from_extracted_document(
        {
            "vendor": "Cloud Host Inc.",
            "date": "2026-03-10",
            "currency": "USD",
            "subtotal": "100.00",
            "tax": "20.00",
            "total": "120.00",
            "artifact_id": "art_123",
        },
        base_currency="USD",
        debit_account="6200",
        credit_account="2000",
        tax_account="1350",
    )
    assert draft["ready"] is True
    assert draft["status"] == "READY_FOR_REVIEW"
    assert draft["artifactId"] == "art_123"
    lines = draft["proposedEntry"]["lines"]
    assert lines == [
        {"account_code": "6200", "debit": "100.00000000"},
        {"account_code": "1350", "debit": "20.00000000"},
        {"account_code": "2000", "credit": "120.00000000"},
    ]


def test_draft_from_extracted_document_refuses_missing_fx_and_tax_account():
    draft = draft_from_extracted_document(
        {"vendor": "EU Vendor", "date": "2026-03-10", "currency": "EUR", "total": "120.00", "tax": "20.00"},
        base_currency="USD",
        debit_account="6200",
        credit_account="2000",
    )
    assert draft["ready"] is False
    assert "fx_rate" in draft["missingFields"]
    assert "tax_account" in draft["missingFields"]
    assert draft["proposedEntry"] is None


def test_generate_recurring_entries_with_auto_reversal():
    entries = generate_recurring_entries(
        reference="rent",
        start_date="2026-01-31",
        periods=3,
        cadence="monthly",
        debit_account="6100",
        credit_account="2100",
        amount="1500.00",
        memo="Office rent accrual",
        auto_reverse=True,
    )
    assert len(entries) == 6
    assert entries[0]["entry_date"] == "2026-01-31"
    assert entries[0]["external_id"] == "sched:rec:rent:1"
    assert entries[1]["reversal"] is True
    assert entries[1]["entry_date"] == "2026-02-01"
    assert entries[2]["entry_date"] == "2026-02-28"  # clamps to Feb month-end


def test_ledger_graph_nodes_are_defined():
    pytest.importorskip("langchain_core")
    from harness.graph_runtime.ledger_nodes import build_ledger_nodes

    defs = build_ledger_nodes()
    types = {d.type for d in defs}
    assert types == {
        "ledger.trial_balance",
        "ledger.close_preview",
        "ledger.suspense_list",
        "ledger.post",
    }
