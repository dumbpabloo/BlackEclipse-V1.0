"""Phase 6 tests: inventory/COGS costing, payroll split entry, equity cap table & SBC."""

from __future__ import annotations

from decimal import Decimal

import pytest
from harness.ledger.equity import build_sbc_schedule, summarize_cap_table
from harness.ledger.inventory import InventoryBook
from harness.ledger.payroll import build_payroll_entry


def _assert_balanced(lines):
    dr = sum(Decimal(line.get("debit", "0")) for line in lines)
    cr = sum(Decimal(line.get("credit", "0")) for line in lines)
    assert dr == cr


def test_inventory_fifo_lifo_and_weighted_average():
    fifo = InventoryBook("WIDGET", method="FIFO")
    fifo.receive(entry_date="2026-01-01", qty="10", unit_cost="5")
    fifo.receive(entry_date="2026-01-05", qty="10", unit_cost="8")
    out = fifo.issue(entry_date="2026-01-10", qty="12")
    assert out["cogs"] == "66.00000000"  # 10*5 + 2*8
    assert out["endingValuation"] == "64.00000000"
    _assert_balanced(out["entry"]["lines"])

    lifo = InventoryBook("WIDGET", method="LIFO")
    lifo.receive(entry_date="2026-01-01", qty="10", unit_cost="5")
    lifo.receive(entry_date="2026-01-05", qty="10", unit_cost="8")
    out_l = lifo.issue(entry_date="2026-01-10", qty="12")
    assert out_l["cogs"] == "90.00000000"  # 10*8 + 2*5

    avg = InventoryBook("WIDGET", method="WEIGHTED_AVERAGE")
    avg.receive(entry_date="2026-01-01", qty="10", unit_cost="5")
    avg.receive(entry_date="2026-01-05", qty="10", unit_cost="8")
    out_a = avg.issue(entry_date="2026-01-10", qty="10")
    assert out_a["cogs"] == "65.00000000"

    with pytest.raises(ValueError):
        avg.issue(entry_date="2026-01-15", qty="999")


def test_payroll_entry_balances_exactly():
    pr = build_payroll_entry(
        pay_date="2026-03-31",
        gross_wages="10000",
        employer_taxes="765",
        employer_benefits="500",
        employee_tax_withholding="2200",
        employee_benefit_deductions="300",
        wages_expense_account="6000",
        employer_tax_expense_account="6010",
        benefits_expense_account="6020",
        net_pay_liability_account="2100",
        tax_withholding_liability_account="2110",
        employer_tax_liability_account="2120",
        benefits_liability_account="2130",
        department="Engineering",
    )
    assert pr["netPay"] == "7500.00000000"
    assert pr["totalEmployerCost"] == "11265.00000000"
    _assert_balanced(pr["entry"]["lines"])


def test_sbc_schedule_and_cap_table():
    sched = build_sbc_schedule(
        grant_id="g1", start_date="2026-01-01", total_fair_value="1000",
        vesting_months=3, sbc_expense_account="6500", apic_account="3100",
    )
    total = sum(Decimal(e["amount"]) for e in sched["entries"])
    assert total == Decimal("1000.00000000")
    for e in sched["entries"]:
        _assert_balanced(e["lines"])

    cap = summarize_cap_table([
        {"holder": "Founder A", "class": "COMMON", "shares": "600000"},
        {"holder": "Investor B", "class": "PREFERRED", "shares": "400000"},
    ])
    assert cap["totalShares"] == "1000000"
    assert cap["rows"][0]["ownershipPct"] == "60.00"
    assert cap["rows"][1]["ownershipPct"] == "40.00"
