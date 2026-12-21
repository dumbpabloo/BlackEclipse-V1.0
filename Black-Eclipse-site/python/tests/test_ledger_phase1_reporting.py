"""Phase 1 reporting, trust & last-mile tests for the General Ledger."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import zipfile

import pytest
from harness.ledger.errors import INVALID_AMOUNT, INVALID_ENTRY, UNBALANCED_ENTRY, LedgerError
from harness.ledger.exports import export as ledger_export
from harness.ledger.report_pack import build_audit_package
from harness.ledger.tools import LEDGER_READ_TOOLS, LEDGER_TOOLS, LEDGER_WRITE_TOOLS
from ledger_helpers import line, make_ledger, make_service, post


def _seed_two_periods(tmp_path):
    svc = make_service(tmp_path)
    lid = make_ledger(svc)
    # January
    post(svc, lid, "2026-01-01", [line("1010", debit="10000"), line("3000", credit="10000")])
    post(svc, lid, "2026-01-15", [line("1010", debit="2000"), line("4000", credit="2000")])
    post(svc, lid, "2026-01-20", [line("6100", debit="500"), line("1010", credit="500")])
    # February
    post(svc, lid, "2026-02-05", [line("1010", debit="5000"), line("3000", credit="5000")])
    post(svc, lid, "2026-02-10", [line("1010", debit="4000"), line("4000", credit="4000")])
    post(svc, lid, "2026-02-20", [line("6100", debit="1000"), line("1010", credit="1000")])
    return svc, lid


def test_equity_statement_reconciles_to_balance_sheet(tmp_path):
    svc, lid = _seed_two_periods(tmp_path)
    eq = svc.equity_statement(lid, start="2026-02-01", end="2026-02-28")
    assert eq["balanced"] is True
    assert eq["openingEquity"] == "11500.00000000"  # 10000 capital + (2000 - 500)
    assert eq["netIncome"] == "3000.00000000"       # 4000 - 1000
    assert eq["equityMovements"]["total"] == "5000.00000000"
    assert eq["closingEquity"] == "19500.00000000"
    assert eq["closingEquity"] == eq["balanceSheetEquity"]


def test_comparative_income_statement_and_common_size(tmp_path):
    svc, lid = _seed_two_periods(tmp_path)
    cmp = svc.compare_income_statements(
        lid,
        start="2026-02-01", end="2026-02-28",
        prior_start="2026-01-01", prior_end="2026-01-31",
        common_size=True,
    )
    assert cmp["balanced"] is True
    assert cmp["revenue"]["total"]["prior"] == "2000.00000000"
    assert cmp["revenue"]["total"]["current"] == "4000.00000000"
    assert cmp["revenue"]["total"]["change"] == "2000.00000000"
    assert cmp["revenue"]["total"]["changePct"] == "100.00"
    assert cmp["netIncome"]["currentPct"] == "75.00"  # 3000 / 4000


def test_comparative_balance_sheet_handles_zero_prior(tmp_path):
    svc = make_service(tmp_path)
    lid = make_ledger(svc)
    post(svc, lid, "2026-02-01", [line("1010", debit="1000"), line("3000", credit="1000")])
    cmp = svc.compare_balance_sheets(
        lid, as_of="2026-02-28", prior_as_of="2026-01-31", common_size=True
    )
    assert cmp["balanced"] is True
    assert cmp["assets"]["total"]["prior"] == "0.00000000"
    assert cmp["assets"]["total"]["changePct"] is None  # never invent inf%


def test_suspense_list_and_reclassify(tmp_path):
    svc = make_service(tmp_path)
    lid = make_ledger(svc)
    post(svc, lid, "2026-01-10", [line("9999", debit="350"), line("1010", credit="350")])

    before = svc.list_suspense(lid)
    assert before["itemCount"] == 1
    assert before["netBalance"] == "350.00000000"

    with pytest.raises(LedgerError) as exc_same:
        svc.reclassify_suspense(
            lid, entry_date="2026-01-11", target_account="9999",
            amount="350", direction="DEBIT_EXPENSE",
        )
    assert exc_same.value.code == INVALID_ENTRY

    with pytest.raises(LedgerError) as exc_neg:
        svc.reclassify_suspense(
            lid, entry_date="2026-01-11", target_account="6100",
            amount="-5", direction="DEBIT_EXPENSE",
        )
    assert exc_neg.value.code == INVALID_AMOUNT

    entry = svc.reclassify_suspense(
        lid, entry_date="2026-01-11", target_account="6100",
        amount="350", direction="DEBIT_EXPENSE", external_id="reclass-1",
    )
    assert entry["source"] == "reclassification"

    after = svc.list_suspense(lid)
    assert after["netBalance"] == "0.00000000"


def test_opening_balances_preview_commit_and_idempotency(tmp_path):
    svc = make_service(tmp_path)
    lid = make_ledger(svc)

    with pytest.raises(LedgerError) as exc_info:
        svc.preview_opening_balances(
            lid, as_of="2026-01-01",
            lines=[line("1010", debit="1000"), line("3000", credit="900")],
        )
    assert exc_info.value.code == UNBALANCED_ENTRY

    balanced = [line("1010", debit="5000"), line("3000", credit="5000")]
    preview = svc.preview_opening_balances(lid, as_of="2026-01-01", lines=balanced)
    assert preview["balanced"] is True
    assert preview["externalId"] == "ob:2026-01-01"

    first = svc.commit_opening_balances(lid, as_of="2026-01-01", lines=balanced)
    assert first["duplicate"] is False
    assert first["source"] == "opening_balance"

    second = svc.commit_opening_balances(lid, as_of="2026-01-01", lines=balanced)
    assert second["duplicate"] is True
    assert second["id"] == first["id"]


def test_statement_pack_html_and_audit_package_zip(tmp_path):
    svc, lid = _seed_two_periods(tmp_path)

    html_export = ledger_export(
        svc, lid, fmt="statement_pack_html", start="2026-01-01", end="2026-02-28"
    )
    assert html_export["format"] == "statement_pack_html"
    assert "Statement of Changes in Equity" in html_export["content"]
    assert "Cash Flow Statement" in html_export["content"]
    assert "19500.00000000" in html_export["content"]

    pkg = build_audit_package(svc, lid, start="2026-01-01", end="2026-02-28")
    assert pkg["contentType"] == "application/zip"
    assert pkg["manifest"]["auditStatus"] == "OK"

    raw = base64.b64decode(pkg["contentBase64"])
    assert hashlib.sha256(raw).hexdigest() == pkg["sha256"]

    with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
        names = set(zf.namelist())
        assert {
            "manifest.json",
            "statement_pack.html",
            "statements.json",
            "trial_balance.csv",
            "journal.csv",
            "audit_log.json",
            "audit_verify.json",
            "attachments_manifest.json",
        }.issubset(names)
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        for fname, meta in manifest["files"].items():
            data = zf.read(fname)
            assert hashlib.sha256(data).hexdigest() == meta["sha256"]
            assert len(data) == meta["bytes"]


def test_phase1_tools_are_registered():
    for name in (
        "ledger_equity_statement",
        "ledger_compare_statements",
        "ledger_suspense_list",
        "ledger_opening_balances_preview",
        "ledger_audit_package",
    ):
        assert name in LEDGER_READ_TOOLS
        assert name in LEDGER_TOOLS
    for name in ("ledger_suspense_reclassify", "ledger_opening_balances_commit"):
        assert name in LEDGER_WRITE_TOOLS
        assert name in LEDGER_TOOLS
