"""Period VAT / GST / Sales Tax return summary derived strictly from postings.

No tax rates are bundled or guessed: the caller supplies the ledger's configured
tax codes (code, jurisdiction, account_code, rate, kind). Output tax (credits)
and input tax (debits) are aggregated directly from journal postings.
"""

from __future__ import annotations

from typing import Any, Iterable, Sequence

from .money import D, ZERO, q_money


def compute_tax_return(
    tax_codes: Sequence[dict[str, Any]],
    postings: Iterable[dict[str, Any]],
    *,
    jurisdiction: str,
    start: str = "",
    end: str = "",
) -> dict[str, Any]:
    """Derive a period tax return summary for one configured jurisdiction."""
    jur = str(jurisdiction or "").strip().upper()
    if not jur:
        raise ValueError("jurisdiction is required")

    selected = [
        tc for tc in tax_codes
        if str(tc.get("jurisdiction") or "").strip().upper() == jur
    ]
    by_account: dict[str, list[dict[str, Any]]] = {}
    for tc in selected:
        acct = str(tc.get("accountCode") or tc.get("account_code") or "").strip()
        if acct:
            by_account.setdefault(acct, []).append(tc)

    totals_by_acct: dict[str, tuple[Any, Any]] = {acct: (ZERO, ZERO) for acct in by_account}
    for row in postings:
        acct = str(row.get("accountCode") or row.get("account_code") or "")
        if acct not in totals_by_acct:
            continue
        dr, cr = totals_by_acct[acct]
        totals_by_acct[acct] = (
            dr + D(row.get("baseDebit") or "0"),
            cr + D(row.get("baseCredit") or "0"),
        )

    boxes: list[dict[str, Any]] = []
    total_output = ZERO
    total_input = ZERO
    for acct, (dr, cr) in sorted(totals_by_acct.items()):
        output_tax = q_money(cr)
        input_tax = q_money(dr)
        total_output = q_money(total_output + output_tax)
        total_input = q_money(total_input + input_tax)
        boxes.append({
            "accountCode": acct,
            "codes": [str(tc.get("code") or "") for tc in by_account[acct]],
            "outputTax": f"{output_tax:f}",
            "inputTax": f"{input_tax:f}",
            "netPayable": f"{q_money(output_tax - input_tax):f}",
        })

    net_payable = q_money(total_output - total_input)
    return {
        "kind": "tax_return",
        "jurisdiction": jur,
        "startDate": start or None,
        "endDate": end or None,
        "outputTaxTotal": f"{total_output:f}",
        "inputTaxTotal": f"{total_input:f}",
        "netPayable": f"{net_payable:f}",
        "position": "PAYABLE" if net_payable > ZERO else ("REFUNDABLE" if net_payable < ZERO else "ZERO"),
        "boxes": boxes,
        "configuredCodeCount": len(selected),
    }


__all__ = ["compute_tax_return"]
