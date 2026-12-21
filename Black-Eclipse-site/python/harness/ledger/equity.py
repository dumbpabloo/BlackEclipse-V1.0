"""Equity / Cap Table summary & ASC 718 Stock-Based Compensation (SBC) vesting."""

from __future__ import annotations

import calendar
from datetime import date
from decimal import Decimal
from typing import Any, Sequence

from .money import D, ZERO, q_money


def _add_months(d: date, months: int) -> date:
    total = (d.year * 12 + (d.month - 1)) + months
    year = total // 12
    month = (total % 12) + 1
    return date(year, month, min(d.day, calendar.monthrange(year, month)[1]))


def build_sbc_schedule(
    *,
    grant_id: str,
    start_date: str,
    total_fair_value: str | Decimal,
    vesting_months: int,
    sbc_expense_account: str,
    apic_account: str,
) -> dict[str, Any]:
    """Straight-line monthly SBC vesting schedule (final month takes remainder)."""
    fv = q_money(D(total_fair_value))
    n = int(vesting_months)
    if fv <= ZERO or n < 1 or n > 120:
        raise ValueError("total_fair_value must be positive and vesting_months in 1..120")

    base = date.fromisoformat(str(start_date)[:10])
    per_month = q_money(fv / Decimal(n))
    remaining = fv
    entries: list[dict[str, Any]] = []

    for i in range(1, n + 1):
        when = _add_months(base, i)
        amt = remaining if i == n else per_month
        remaining = q_money(remaining - amt)
        entries.append({
            "period": i,
            "entry_date": when.isoformat(),
            "amount": f"{amt:f}",
            "source": "sbc_vesting",
            "external_id": f"sbc:{grant_id}:{i}",
            "memo": f"SBC vesting {grant_id} ({i}/{n})",
            "lines": [
                {"account_code": sbc_expense_account, "debit": f"{amt:f}"},
                {"account_code": apic_account, "credit": f"{amt:f}"},
            ],
        })

    return {
        "grantId": grant_id,
        "totalFairValue": f"{fv:f}",
        "vestingMonths": n,
        "entries": entries,
    }


def summarize_cap_table(holders: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Compute exact share totals and ownership % per holder."""
    total_shares = sum((D(h.get("shares") or "0") for h in holders), ZERO)
    rows = []
    for h in holders:
        shares = D(h.get("shares") or "0")
        pct = None if total_shares == ZERO else format(((shares / total_shares) * Decimal("100")).quantize(Decimal("0.01")), "f")
        rows.append({
            "holder": str(h.get("holder") or h.get("name") or ""),
            "securityClass": str(h.get("class") or "COMMON"),
            "shares": format(shares, "f"),
            "ownershipPct": pct,
        })
    return {
        "totalShares": format(total_shares, "f"),
        "holderCount": len(rows),
        "rows": rows,
    }


__all__ = ["build_sbc_schedule", "summarize_cap_table"]
