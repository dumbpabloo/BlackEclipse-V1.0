"""AR/AP operational helpers: credit notes, bad-debt write-offs, FX settlement, 1099.

Pure `Decimal` builders returning balanced entry proposals or compliance reports.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Optional, Sequence

from .money import D, ZERO, q_money


def build_credit_note_entry(
    *,
    entry_date: str,
    ar_account: str,
    revenue_account: str,
    net_amount: str | Decimal,
    tax_amount: str | Decimal = "0",
    tax_account: Optional[str] = None,
    memo: str = "Customer credit note",
) -> dict[str, Any]:
    """Balanced AR credit note: Dr Revenue (+ Dr Tax) / Cr AR."""
    net = q_money(D(net_amount))
    tax = q_money(D(tax_amount))
    if net <= ZERO or tax < ZERO:
        raise ValueError("net_amount must be positive and tax_amount non-negative")
    if tax > ZERO and not tax_account:
        raise ValueError("tax_account is required when tax_amount > 0")
    total = q_money(net + tax)
    lines = [{"account_code": revenue_account, "debit": f"{net:f}"}]
    if tax > ZERO and tax_account:
        lines.append({"account_code": tax_account, "debit": f"{tax:f}"})
    lines.append({"account_code": ar_account, "credit": f"{total:f}"})
    return {
        "entry_date": entry_date,
        "memo": memo,
        "source": "credit_note",
        "total": f"{total:f}",
        "lines": lines,
    }


def build_write_off_entry(
    *,
    entry_date: str,
    amount: str | Decimal,
    ar_account: str,
    bad_debt_or_allowance_account: str,
    memo: str = "Bad debt write-off",
) -> dict[str, Any]:
    """Dr Bad Debt / Allowance, Cr AR."""
    amt = q_money(D(amount))
    if amt <= ZERO:
        raise ValueError("write-off amount must be positive")
    return {
        "entry_date": entry_date,
        "memo": memo,
        "source": "write_off",
        "lines": [
            {"account_code": bad_debt_or_allowance_account, "debit": f"{amt:f}"},
            {"account_code": ar_account, "credit": f"{amt:f}"},
        ],
    }


def compute_settlement_fx_entry(
    *,
    kind: str,
    entry_date: str,
    foreign_amount: str | Decimal,
    issue_fx_rate: str | Decimal,
    settlement_fx_rate: str | Decimal,
    bank_account: str,
    control_account: str,
    fx_gain_account: str,
    fx_loss_account: str,
    memo: str = "",
) -> dict[str, Any]:
    """Settle a foreign-currency invoice (AR) or bill (AP) with realized FX gain/loss."""
    amt = q_money(D(foreign_amount))
    r_issue = D(issue_fx_rate)
    r_settle = D(settlement_fx_rate)
    if amt <= ZERO or r_issue <= ZERO or r_settle <= ZERO:
        raise ValueError("amount and FX rates must be positive")

    carrying = q_money(amt * r_issue)
    settled = q_money(amt * r_settle)
    diff = q_money(settled - carrying)

    k = str(kind or "").strip().upper()
    lines: list[dict[str, str]] = []
    if k == "INVOICE":
        # Collecting AR: >0 diff is FX gain, <0 diff is FX loss
        lines.append({"account_code": bank_account, "debit": f"{settled:f}"})
        if diff < ZERO:
            lines.append({"account_code": fx_loss_account, "debit": f"{abs(diff):f}"})
        lines.append({"account_code": control_account, "credit": f"{carrying:f}"})
        if diff > ZERO:
            lines.append({"account_code": fx_gain_account, "credit": f"{diff:f}"})
        realized_gain_loss = diff
    elif k == "BILL":
        # Paying AP: paying more base cash (diff > 0) is FX loss
        lines.append({"account_code": control_account, "debit": f"{carrying:f}"})
        if diff > ZERO:
            lines.append({"account_code": fx_loss_account, "debit": f"{diff:f}"})
        lines.append({"account_code": bank_account, "credit": f"{settled:f}"})
        if diff < ZERO:
            lines.append({"account_code": fx_gain_account, "credit": f"{abs(diff):f}"})
        realized_gain_loss = -diff
    else:
        raise ValueError("kind must be INVOICE or BILL")

    return {
        "kind": k,
        "carryingBase": f"{carrying:f}",
        "settledBase": f"{settled:f}",
        "realizedGainLoss": f"{q_money(realized_gain_loss):f}",
        "entry": {
            "entry_date": entry_date,
            "memo": memo or f"FX settlement ({k})",
            "source": "fx_settlement",
            "lines": lines,
        },
    }


def summarize_1099_payments(
    payments: Sequence[dict[str, Any]],
    *,
    tax_year: int,
    threshold: str | Decimal = "600.00",
) -> dict[str, Any]:
    """Aggregate contractor payments for a calendar year and flag >= threshold."""
    thr = q_money(D(threshold))
    prefix = f"{int(tax_year)}-"
    by_vendor: dict[str, dict[str, Any]] = {}
    for p in payments:
        when = str(p.get("date") or "")
        if not when.startswith(prefix):
            continue
        vid = str(p.get("party_id") or p.get("vendor_id") or "").strip()
        if not vid:
            continue
        entry = by_vendor.setdefault(vid, {
            "partyId": vid,
            "name": str(p.get("name") or vid),
            "taxId": p.get("tax_id") or p.get("taxId"),
            "total": ZERO,
            "paymentCount": 0,
        })
        entry["total"] = q_money(entry["total"] + D(p.get("amount") or "0"))
        entry["paymentCount"] += 1

    rows = []
    reportable = 0
    for item in sorted(by_vendor.values(), key=lambda x: x["name"]):
        is_rep = item["total"] >= thr
        if is_rep:
            reportable += 1
        rows.append({
            **item,
            "total": f"{item['total']:f}",
            "reportable": is_rep,
        })
    return {
        "taxYear": int(tax_year),
        "threshold": f"{thr:f}",
        "vendorCount": len(rows),
        "reportableCount": reportable,
        "vendors": rows,
    }


__all__ = [
    "build_credit_note_entry",
    "build_write_off_entry",
    "compute_settlement_fx_entry",
    "summarize_1099_payments",
]
