"""Phase 3 accounting intake, transfer-pair matching, and recurring templates.

Pure, deterministic helpers — NOTHING here posts to the journal directly:
every function returns structured proposals that the operator or agent reviews
and commits through the normal `LedgerService.post` approval gate.

Three capabilities:
1. `detect_transfer_pairs`: matches opposite-sign, equal-magnitude statement
   rows across two cash accounts within a date window and proposes a single
   balanced transfer entry (`Dr receiving_bank / Cr sending_bank`).
2. `draft_from_extracted_document`: converts structured output from
   `document_intelligence` (receipt/invoice OCR) into a draft balanced entry
   preview while explicitly flagging missing fields — never inventing tax, FX,
   or account codes.
3. `generate_recurring_entries`: expands a recurring journal/accrual template
   (monthly/quarterly/annual) into idempotent posting specs
   (`sched:rec:<ref>:<seq>`), optionally pairing each accrual with an
   auto-reversal on the first day of the next period.
"""

from __future__ import annotations

import calendar
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Optional, Sequence

from .money import D, ZERO, q_money


def _parse_iso(value: object) -> Optional[date]:
    text = str(value or "").strip()[:10]
    if not text:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def detect_transfer_pairs(
    rows: Sequence[dict[str, Any]],
    *,
    window_days: int = 3,
    tolerance: str | Decimal = "0.01",
) -> dict[str, Any]:
    """Detect probable inter-account cash transfers without auto-posting.

    Each input row carries:
      `account_code`, `date` (YYYY-MM-DD), `amount` (signed decimal string;
      negative = outflow, positive = inflow), optional `id` / `description`.

    A pair matches only when:
      - the two rows belong to DIFFERENT accounts,
      - signs are strictly opposite (one outflow, one inflow),
      - | |out| - |in| | <= tolerance,
      - |date_in - date_out| <= window_days.
    Ambiguous ties are flagged in `ambiguous` rather than silently paired.
    """
    tol = abs(D(tolerance))
    outflows = [r for r in rows if D(r.get("amount") or "0") < ZERO]
    inflows = [r for r in rows if D(r.get("amount") or "0") > ZERO]

    used_in: set[int] = set()
    used_out: set[int] = set()
    pairs: list[dict[str, Any]] = []
    ambiguous: list[dict[str, Any]] = []

    for oi, out_row in enumerate(outflows):
        out_acct = str(out_row.get("account_code") or "").strip()
        out_amt = abs(D(out_row.get("amount") or "0"))
        out_date = _parse_iso(out_row.get("date"))
        if not out_acct or out_date is None:
            continue

        candidates: list[tuple[int, dict[str, Any], int, Decimal]] = []
        for ii, in_row in enumerate(inflows):
            if ii in used_in:
                continue
            in_acct = str(in_row.get("account_code") or "").strip()
            if not in_acct or in_acct == out_acct:
                continue
            in_amt = D(in_row.get("amount") or "0")
            in_date = _parse_iso(in_row.get("date"))
            if in_date is None:
                continue
            day_gap = abs((in_date - out_date).days)
            amt_gap = abs(in_amt - out_amt)
            if day_gap <= window_days and amt_gap <= tol:
                candidates.append((ii, in_row, day_gap, amt_gap))

        if len(candidates) == 1:
            ii, in_row, day_gap, amt_gap = candidates[0]
            used_out.add(oi)
            used_in.add(ii)
            amount_str = f"{q_money(out_amt):f}"
            in_acct = str(in_row.get("account_code")).strip()
            pairs.append({
                "status": "PROPOSED_TRANSFER",
                "fromAccount": out_acct,
                "toAccount": in_acct,
                "amount": amount_str,
                "date": out_date.isoformat(),
                "dayGap": day_gap,
                "amountDiff": f"{q_money(amt_gap):f}",
                "outRowId": out_row.get("id"),
                "inRowId": in_row.get("id"),
                "entry": {
                    "entry_date": out_date.isoformat(),
                    "memo": f"Transfer {out_acct} -> {in_acct}",
                    "source": "transfer_match",
                    "lines": [
                        {"account_code": in_acct, "debit": amount_str},
                        {"account_code": out_acct, "credit": amount_str},
                    ],
                },
            })
        elif len(candidates) > 1:
            ambiguous.append({
                "outRowId": out_row.get("id"),
                "fromAccount": out_acct,
                "amount": f"{q_money(out_amt):f}",
                "candidateCount": len(candidates),
                "candidateRowIds": [c[1].get("id") for c in candidates],
            })

    return {
        "pairCount": len(pairs),
        "ambiguousCount": len(ambiguous),
        "pairs": pairs,
        "ambiguous": ambiguous,
    }


def draft_from_extracted_document(
    extracted: dict[str, Any],
    *,
    base_currency: str = "USD",
    debit_account: Optional[str] = None,
    credit_account: Optional[str] = None,
    tax_account: Optional[str] = None,
) -> dict[str, Any]:
    """Build a draft balanced journal preview from OCR/document-intelligence output.

    Refuses to invent missing dates, totals, tax accounts, or FX rates: every
    missing piece is listed in `missingFields` and sets `ready=False`.
    """
    missing: list[str] = []
    warnings: list[str] = []

    vendor = str(extracted.get("vendor") or extracted.get("party") or "").strip()
    doc_date = _parse_iso(extracted.get("date") or extracted.get("issue_date"))
    currency = str(extracted.get("currency") or base_currency).strip().upper()
    artifact_id = extracted.get("artifact_id") or extracted.get("artifactId")

    if doc_date is None:
        missing.append("date")
    if not debit_account:
        missing.append("debit_account")
    if not credit_account:
        missing.append("credit_account")

    raw_total = extracted.get("total")
    raw_tax = extracted.get("tax")
    raw_subtotal = extracted.get("subtotal")

    total = q_money(D(raw_total)) if raw_total not in (None, "") else ZERO
    tax = q_money(D(raw_tax)) if raw_tax not in (None, "") else ZERO
    subtotal = q_money(D(raw_subtotal)) if raw_subtotal not in (None, "") else (total - tax)

    if total <= ZERO:
        missing.append("total")
    if currency != base_currency.upper():
        warnings.append(f"Document currency {currency} differs from base {base_currency.upper()}; supply fx_rate before posting.")
        missing.append("fx_rate")
    if tax > ZERO and not tax_account:
        missing.append("tax_account")
    if tax > ZERO and subtotal + tax != total:
        warnings.append(f"Extracted subtotal ({subtotal}) + tax ({tax}) != total ({total}); verify OCR figures.")

    lines: list[dict[str, str]] = []
    if not missing:
        if tax > ZERO and tax_account:
            lines.append({"account_code": debit_account, "debit": f"{q_money(subtotal):f}"})
            lines.append({"account_code": tax_account, "debit": f"{q_money(tax):f}"})
            lines.append({"account_code": credit_account, "credit": f"{q_money(total):f}"})
        else:
            lines.append({"account_code": debit_account, "debit": f"{q_money(total):f}"})
            lines.append({"account_code": credit_account, "credit": f"{q_money(total):f}"})

    memo = vendor or str(extracted.get("memo") or "Draft from extracted document")
    return {
        "status": "READY_FOR_REVIEW" if not missing else "NEEDS_INPUT",
        "ready": len(missing) == 0,
        "vendor": vendor or None,
        "currency": currency,
        "subtotal": f"{q_money(subtotal):f}",
        "tax": f"{q_money(tax):f}",
        "total": f"{q_money(total):f}",
        "artifactId": artifact_id,
        "missingFields": missing,
        "warnings": warnings,
        "proposedEntry": None if missing else {
            "entry_date": doc_date.isoformat(),
            "memo": memo,
            "source": "ocr_intake",
            "lines": lines,
        },
    }


def _add_months(d: date, months: int) -> date:
    total = (d.year * 12 + (d.month - 1)) + months
    year = total // 12
    month = (total % 12) + 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last_day))


def generate_recurring_entries(
    *,
    reference: str,
    start_date: str,
    periods: int,
    cadence: str = "monthly",
    debit_account: str,
    credit_account: str,
    amount: str | Decimal,
    memo: str = "",
    auto_reverse: bool = False,
) -> list[dict[str, Any]]:
    """Expand a recurring journal or accrual template into idempotent entry specs."""
    base = _parse_iso(start_date)
    if base is None:
        raise ValueError(f"invalid start_date: {start_date!r}")
    count = int(periods)
    if count < 1 or count > 120:
        raise ValueError("periods must be between 1 and 120")
    amt = q_money(D(amount))
    if amt <= ZERO:
        raise ValueError("amount must be positive")

    step_months = {"monthly": 1, "quarterly": 3, "annual": 12}.get(
        str(cadence or "monthly").strip().lower()
    )
    if step_months is None:
        raise ValueError(f"unsupported cadence: {cadence!r}")

    amt_str = f"{amt:f}"
    label = str(memo or f"Recurring {reference}").strip()
    out: list[dict[str, Any]] = []
    for i in range(count):
        seq = i + 1
        when = _add_months(base, i * step_months)
        out.append({
            "sequence": seq,
            "entry_date": when.isoformat(),
            "memo": f"{label} ({seq}/{count})",
            "source": "recurring",
            "external_id": f"sched:rec:{reference}:{seq}",
            "lines": [
                {"account_code": debit_account, "debit": amt_str},
                {"account_code": credit_account, "credit": amt_str},
            ],
        })
        if auto_reverse:
            rev_date = (when + timedelta(days=1)) if when.day == calendar.monthrange(when.year, when.month)[1] else _add_months(date(when.year, when.month, 1), 1)
            out.append({
                "sequence": seq,
                "reversal": True,
                "entry_date": rev_date.isoformat(),
                "memo": f"Auto-reversal: {label} ({seq}/{count})",
                "source": "recurring_reversal",
                "external_id": f"sched:rec:{reference}:{seq}:rev",
                "lines": [
                    {"account_code": credit_account, "debit": amt_str},
                    {"account_code": debit_account, "credit": amt_str},
                ],
            })
    return out


__all__ = [
    "detect_transfer_pairs",
    "draft_from_extracted_document",
    "generate_recurring_entries",
]
