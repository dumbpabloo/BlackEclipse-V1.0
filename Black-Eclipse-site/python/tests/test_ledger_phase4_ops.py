"""Phase 4 tests: fixed asset disposal, ASC 842 lease schedule, tax return, AR/AP ops."""

from __future__ import annotations

from decimal import Decimal

from harness.ledger.arap_ops import (
    build_credit_note_entry,
    build_write_off_entry,
    compute_settlement_fx_entry,
    summarize_1099_payments,
)
from harness.ledger.fixed_assets import build_disposal_entry, build_lease_schedule
from harness.ledger.tax_returns import compute_tax_return


def _assert_balanced(lines):
    dr = sum(Decimal(line.get("debit", "0")) for line in lines)
    cr = sum(Decimal(line.get("credit", "0")) for line in lines)
    assert dr == cr, f"unbalanced: Dr {dr} != Cr {cr}"


def test_fixed_asset_disposal_gain_and_loss():
    gain = build_disposal_entry(
        disposal_date="2026-06-30", cost="10000", accumulated_depreciation="6000",
        proceeds="5500", asset_account="1500", accum_dep_account="1510",
        cash_account="1010", gain_account="7010", loss_account="7020",
    )
    assert gain["netBookValue"] == "4000.00000000"
    assert gain["gainLoss"] == "1500.00000000"
    assert gain["outcome"] == "GAIN"
    _assert_balanced(gain["entry"]["lines"])

    loss = build_disposal_entry(
        disposal_date="2026-06-30", cost="10000", accumulated_depreciation="6000",
        proceeds="2500", asset_account="1500", accum_dep_account="1510",
        cash_account="1010", gain_account="7010", loss_account="7020",
    )
    assert loss["outcome"] == "LOSS"
    assert loss["gainLoss"] == "-1500.00000000"
    _assert_balanced(loss["entry"]["lines"])


def test_lease_schedule_amortizes_to_zero():
    sched = build_lease_schedule(
        start_date="2026-01-01", monthly_payment="1000", periods=12,
        annual_discount_rate="0.06",
        rou_asset_account="1600", lease_liability_account="2400",
        interest_expense_account="6800", amortization_expense_account="6700",
        accum_amort_account="1610", cash_account="1010", reference="hq",
    )
    assert sched["endingLiability"] == "0.00000000"
    _assert_balanced(sched["initialEntry"]["lines"])
    for row in sched["schedule"]:
        _assert_balanced(row["paymentEntry"]["lines"])
        _assert_balanced(row["amortizationEntry"]["lines"])


def test_tax_return_summary():
    codes = [
        {"code": "VAT20", "jurisdiction": "UK", "accountCode": "2200", "rate": "0.20"},
        {"code": "ST8", "jurisdiction": "US-CA", "accountCode": "2210", "rate": "0.08"},
    ]
    postings = [
        {"accountCode": "2200", "baseCredit": "400.00", "baseDebit": "0"},
        {"accountCode": "2200", "baseCredit": "0", "baseDebit": "150.00"},
        {"accountCode": "2210", "baseCredit": "99.00", "baseDebit": "0"},
    ]
    ret = compute_tax_return(codes, postings, jurisdiction="UK", start="2026-01-01", end="2026-03-31")
    assert ret["outputTaxTotal"] == "400.00000000"
    assert ret["inputTaxTotal"] == "150.00000000"
    assert ret["netPayable"] == "250.00000000"
    assert ret["position"] == "PAYABLE"


def test_arap_credit_note_write_off_fx_and_1099():
    cn = build_credit_note_entry(
        entry_date="2026-03-15", ar_account="1100", revenue_account="4000",
        net_amount="500", tax_amount="100", tax_account="2200",
    )
    _assert_balanced(cn["lines"])

    wo = build_write_off_entry(
        entry_date="2026-03-31", amount="250", ar_account="1100",
        bad_debt_or_allowance_account="6900",
    )
    _assert_balanced(wo["lines"])

    fx_ar = compute_settlement_fx_entry(
        kind="INVOICE", entry_date="2026-04-01", foreign_amount="1000",
        issue_fx_rate="1.10", settlement_fx_rate="1.15",
        bank_account="1010", control_account="1100",
        fx_gain_account="7100", fx_loss_account="7110",
    )
    assert fx_ar["realizedGainLoss"] == "50.00000000"
    _assert_balanced(fx_ar["entry"]["lines"])

    fx_ap = compute_settlement_fx_entry(
        kind="BILL", entry_date="2026-04-01", foreign_amount="1000",
        issue_fx_rate="1.10", settlement_fx_rate="1.15",
        bank_account="1010", control_account="2000",
        fx_gain_account="7100", fx_loss_account="7110",
    )
    assert fx_ap["realizedGainLoss"] == "-50.00000000"
    _assert_balanced(fx_ap["entry"]["lines"])

    r1099 = summarize_1099_payments(
        [
            {"party_id": "v1", "name": "Alice", "date": "2026-02-01", "amount": "400"},
            {"party_id": "v1", "name": "Alice", "date": "2026-05-01", "amount": "350"},
            {"party_id": "v2", "name": "Bob", "date": "2026-03-01", "amount": "500"},
            {"party_id": "v2", "name": "Bob", "date": "2025-12-31", "amount": "500"},
        ],
        tax_year=2026,
    )
    assert r1099["reportableCount"] == 1
    assert r1099["vendors"][0]["name"] == "Alice"
    assert r1099["vendors"][0]["reportable"] is True
