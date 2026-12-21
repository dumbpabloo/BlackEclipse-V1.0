"""Payroll split-journal entry builder.

Converts a payroll summary (gross wages, employer taxes, benefits, employee
withholdings, net pay) into an exact, balanced double-entry journal proposal.
Never guesses tax rates or withholding tables.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Optional

from .money import D, ZERO, q_money


def build_payroll_entry(
    *,
    pay_date: str,
    gross_wages: str | Decimal,
    employer_taxes: str | Decimal = "0",
    employer_benefits: str | Decimal = "0",
    employee_tax_withholding: str | Decimal = "0",
    employee_benefit_deductions: str | Decimal = "0",
    wages_expense_account: str,
    employer_tax_expense_account: str,
    benefits_expense_account: str,
    net_pay_liability_account: str,
    tax_withholding_liability_account: str,
    employer_tax_liability_account: str,
    benefits_liability_account: str,
    department: Optional[str] = None,
    memo: str = "Payroll run",
) -> dict[str, Any]:
    """Build a balanced payroll journal entry from supplied run totals."""
    gross = q_money(D(gross_wages))
    er_tax = q_money(D(employer_taxes))
    er_ben = q_money(D(employer_benefits))
    ee_tax = q_money(D(employee_tax_withholding))
    ee_ben = q_money(D(employee_benefit_deductions))

    if any(v < ZERO for v in (gross, er_tax, er_ben, ee_tax, ee_ben)) or gross <= ZERO:
        raise ValueError("gross_wages must be positive and all other amounts non-negative")

    net_pay = q_money(gross - ee_tax - ee_ben)
    if net_pay < ZERO:
        raise ValueError("employee deductions exceed gross_wages")

    dims = {"department": department.strip()} if department else {}
    lines: list[dict[str, Any]] = [
        {"account_code": wages_expense_account, "debit": f"{gross:f}", "dimensions": dims},
    ]
    if er_tax > ZERO:
        lines.append({"account_code": employer_tax_expense_account, "debit": f"{er_tax:f}", "dimensions": dims})
    if er_ben > ZERO:
        lines.append({"account_code": benefits_expense_account, "debit": f"{er_ben:f}", "dimensions": dims})

    if net_pay > ZERO:
        lines.append({"account_code": net_pay_liability_account, "credit": f"{net_pay:f}"})
    if ee_tax > ZERO:
        lines.append({"account_code": tax_withholding_liability_account, "credit": f"{ee_tax:f}"})
    if er_tax > ZERO:
        lines.append({"account_code": employer_tax_liability_account, "credit": f"{er_tax:f}"})
    total_ben_liab = q_money(er_ben + ee_ben)
    if total_ben_liab > ZERO:
        lines.append({"account_code": benefits_liability_account, "credit": f"{total_ben_liab:f}"})

    total_cost = q_money(gross + er_tax + er_ben)
    return {
        "payDate": str(pay_date)[:10],
        "grossWages": f"{gross:f}",
        "netPay": f"{net_pay:f}",
        "totalEmployerCost": f"{total_cost:f}",
        "entry": {
            "entry_date": str(pay_date)[:10],
            "memo": memo,
            "source": "payroll",
            "lines": lines,
        },
    }


__all__ = ["build_payroll_entry"]
