"""Fixed asset disposal & Lease (ASC 842 / IFRS 16) schedule builders.

Pure, exact-`Decimal` calculators that emit balanced journal-entry proposals.
Nothing here mutates the book directly; commit via `LedgerService.post`.
"""

from __future__ import annotations

import calendar
from datetime import date
from decimal import Decimal
from typing import Any, Optional

from .money import D, ZERO, q_money


def _add_months(d: date, months: int) -> date:
    total = (d.year * 12 + (d.month - 1)) + months
    year = total // 12
    month = (total % 12) + 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last_day))


def build_disposal_entry(
    *,
    disposal_date: str,
    cost: str | Decimal,
    accumulated_depreciation: str | Decimal,
    proceeds: str | Decimal,
    asset_account: str,
    accum_dep_account: str,
    cash_account: str,
    gain_account: str,
    loss_account: str,
    memo: str = "",
) -> dict[str, Any]:
    """Compute NBV, gain/loss, and a balanced disposal journal entry."""
    c = q_money(D(cost))
    acc = q_money(D(accumulated_depreciation))
    proc = q_money(D(proceeds))
    if c <= ZERO:
        raise ValueError("cost must be positive")
    if acc < ZERO or acc > c:
        raise ValueError("accumulated_depreciation must be between 0 and cost")
    if proc < ZERO:
        raise ValueError("proceeds cannot be negative")

    nbv = q_money(c - acc)
    gain_loss = q_money(proc - nbv)  # >0 gain, <0 loss

    lines: list[dict[str, str]] = []
    if proc > ZERO:
        lines.append({"account_code": cash_account, "debit": f"{proc:f}"})
    if acc > ZERO:
        lines.append({"account_code": accum_dep_account, "debit": f"{acc:f}"})
    if gain_loss < ZERO:
        lines.append({"account_code": loss_account, "debit": f"{abs(gain_loss):f}"})
    lines.append({"account_code": asset_account, "credit": f"{c:f}"})
    if gain_loss > ZERO:
        lines.append({"account_code": gain_account, "credit": f"{gain_loss:f}"})

    return {
        "cost": f"{c:f}",
        "accumulatedDepreciation": f"{acc:f}",
        "netBookValue": f"{nbv:f}",
        "proceeds": f"{proc:f}",
        "gainLoss": f"{gain_loss:f}",
        "outcome": "GAIN" if gain_loss > ZERO else ("LOSS" if gain_loss < ZERO else "BREAKEVEN"),
        "entry": {
            "entry_date": disposal_date,
            "memo": memo or "Fixed asset disposal",
            "source": "asset_disposal",
            "lines": lines,
        },
    }


def build_lease_schedule(
    *,
    start_date: str,
    monthly_payment: str | Decimal,
    periods: int,
    annual_discount_rate: str | Decimal,
    rou_asset_account: str,
    lease_liability_account: str,
    interest_expense_account: str,
    amortization_expense_account: str,
    accum_amort_account: str,
    cash_account: str,
    reference: str = "lease",
) -> dict[str, Any]:
    """Compute ASC 842 / IFRS 16 ROU asset, lease liability, and monthly schedule.

    PV = sum_{t=1..N} PMT / (1 + r)^t, where r = annual_discount_rate / 12.
    Final period absorbs any rounding cent so ending liability == 0.00 exactly.
    """
    pmt = q_money(D(monthly_payment))
    n = int(periods)
    ann_rate = D(annual_discount_rate)
    if pmt <= ZERO:
        raise ValueError("monthly_payment must be positive")
    if n < 1 or n > 600:
        raise ValueError("periods must be between 1 and 600")
    if ann_rate < ZERO:
        raise ValueError("annual_discount_rate cannot be negative")

    base = date.fromisoformat(str(start_date)[:10])
    r = ann_rate / Decimal("12")

    if r == ZERO:
        pv = q_money(pmt * Decimal(n))
    else:
        one_plus_r = Decimal("1") + r
        factor = (Decimal("1") - (one_plus_r ** (-n))) / r
        pv = q_money(pmt * factor)

    initial_entry = {
        "entry_date": base.isoformat(),
        "memo": f"Initial recognition: {reference}",
        "source": "lease_recognition",
        "external_id": f"lease:{reference}:init",
        "lines": [
            {"account_code": rou_asset_account, "debit": f"{pv:f}"},
            {"account_code": lease_liability_account, "credit": f"{pv:f}"},
        ],
    }

    balance = pv
    base_amort = q_money(pv / Decimal(n))
    remaining_amort = pv
    schedule: list[dict[str, Any]] = []

    for i in range(1, n + 1):
        when = _add_months(base, i)
        interest = q_money(balance * r)
        if i == n:
            principal = balance
            actual_pmt = q_money(principal + interest)
            amort = remaining_amort
        else:
            principal = q_money(pmt - interest)
            actual_pmt = pmt
            amort = base_amort
        balance = q_money(balance - principal)
        remaining_amort = q_money(remaining_amort - amort)
        schedule.append({
            "period": i,
            "date": when.isoformat(),
            "payment": f"{actual_pmt:f}",
            "interest": f"{interest:f}",
            "principal": f"{principal:f}",
            "endingLiability": f"{balance:f}",
            "rouAmortization": f"{amort:f}",
            "paymentEntry": {
                "entry_date": when.isoformat(),
                "memo": f"Lease payment {reference} ({i}/{n})",
                "source": "lease_payment",
                "external_id": f"lease:{reference}:pmt:{i}",
                "lines": [
                    {"account_code": lease_liability_account, "debit": f"{principal:f}"},
                    {"account_code": interest_expense_account, "debit": f"{interest:f}"},
                    {"account_code": cash_account, "credit": f"{actual_pmt:f}"},
                ],
            },
            "amortizationEntry": {
                "entry_date": when.isoformat(),
                "memo": f"ROU amortization {reference} ({i}/{n})",
                "source": "lease_amortization",
                "external_id": f"lease:{reference}:amort:{i}",
                "lines": [
                    {"account_code": amortization_expense_account, "debit": f"{amort:f}"},
                    {"account_code": accum_amort_account, "credit": f"{amort:f}"},
                ],
            },
        })

    return {
        "reference": reference,
        "startDate": base.isoformat(),
        "periods": n,
        "presentValue": f"{pv:f}",
        "totalPayments": f"{q_money(sum((D(row['payment']) for row in schedule), ZERO)):f}",
        "totalInterest": f"{q_money(sum((D(row['interest']) for row in schedule), ZERO)):f}",
        "endingLiability": schedule[-1]["endingLiability"],
        "initialEntry": initial_entry,
        "schedule": schedule,
    }


__all__ = ["build_disposal_entry", "build_lease_schedule"]
