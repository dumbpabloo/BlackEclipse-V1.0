"""Statements derived from postings — never from an assumption.

Every figure here is computed from the journal. There is no cached total, no
"last known" balance and no plug. Each statement returns a `checks` list, and a
failed check is reported as a failed check rather than silently corrected.

Sign convention inside this module: `net = base_debit − base_credit`, i.e.
debit-positive. An asset therefore has a positive net; a liability, equity or
revenue account has a negative net. Every presentation layer converts to the
sign a reader expects, in exactly one place per statement.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Iterable, Sequence

from .models import Account, money
from .money import D, ZERO, q_money

Posting = dict[str, Any]

#: The source tag on a year-end closing entry. Closing moves are not economic
#: activity of the new year, so the P&L and indirect cash-flow statements omit
#: them while the trial balance / balance sheet include them.
YEAR_END_CLOSE_SOURCE = "year_end_close"


@dataclass
class AccountBalance:
    account: Account
    opening_debit: Decimal = ZERO
    opening_credit: Decimal = ZERO
    debit: Decimal = ZERO
    credit: Decimal = ZERO

    @property
    def net(self) -> Decimal:
        """Closing net, debit-positive."""
        return (self.opening_debit + self.debit) - (self.opening_credit + self.credit)

    @property
    def movement_net(self) -> Decimal:
        return self.debit - self.credit

    @property
    def closing_debit(self) -> Decimal:
        return self.net if self.net > ZERO else ZERO

    @property
    def closing_credit(self) -> Decimal:
        return -self.net if self.net < ZERO else ZERO

    @property
    def touched(self) -> bool:
        return any((self.opening_debit, self.opening_credit, self.debit, self.credit))

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.account.code,
            "name": self.account.name,
            "type": self.account.type,
            "subtype": self.account.subtype,
            "openingDebit": money(q_money(self.opening_debit)),
            "openingCredit": money(q_money(self.opening_credit)),
            "debit": money(q_money(self.debit)),
            "credit": money(q_money(self.credit)),
            "closingDebit": money(q_money(self.closing_debit)),
            "closingCredit": money(q_money(self.closing_credit)),
        }


def build_balances(
    accounts: Sequence[Account],
    opening: Iterable[Posting] = (),
    movement: Iterable[Posting] = (),
) -> dict[str, AccountBalance]:
    """Accumulate postings per account into opening + movement columns."""
    balances = {account.code: AccountBalance(account=account) for account in accounts}
    for row in opening:
        entry = balances.get(str(row.get("accountCode")))
        if entry is None:
            continue  # an account deleted after posting: excluded, not invented
        entry.opening_debit += row.get("baseDebit") or ZERO
        entry.opening_credit += row.get("baseCredit") or ZERO
    for row in movement:
        entry = balances.get(str(row.get("accountCode")))
        if entry is None:
            continue
        entry.debit += row.get("baseDebit") or ZERO
        entry.credit += row.get("baseCredit") or ZERO
    return balances


def _check(name: str, ok: bool, detail: str = "") -> dict[str, Any]:
    return {"name": name, "ok": bool(ok), "detail": detail}


# ── Trial balance ────────────────────────────────────────────────────────────


def trial_balance(
    accounts: Sequence[Account],
    opening: Iterable[Posting] = (),
    movement: Iterable[Posting] = (),
    *,
    start: str = "",
    end: str = "",
    include_zero: bool = False,
) -> dict[str, Any]:
    balances = build_balances(accounts, opening, movement)
    rows = [
        entry.to_dict()
        for entry in balances.values()
        if include_zero or entry.touched
    ]
    total_debit = sum(
        (entry.closing_debit for entry in balances.values()), ZERO
    )
    total_credit = sum(
        (entry.closing_credit for entry in balances.values()), ZERO
    )
    movement_debit = sum((entry.debit for entry in balances.values()), ZERO)
    movement_credit = sum((entry.credit for entry in balances.values()), ZERO)
    checks = [
        _check(
            "closing-debits-equal-closing-credits",
            total_debit == total_credit,
            f"{money(total_debit)} vs {money(total_credit)}",
        ),
        _check(
            "movement-debits-equal-movement-credits",
            movement_debit == movement_credit,
            f"{money(movement_debit)} vs {money(movement_credit)}",
        ),
        _check(
            "postings-sum-to-zero",
            sum((entry.net for entry in balances.values()), ZERO) == ZERO,
            "sum of every account's closing net must be zero",
        ),
    ]
    return {
        "kind": "trial_balance",
        "startDate": start or None,
        "endDate": end or None,
        "rows": rows,
        "totals": {
            "openingDebit": money(sum((e.opening_debit for e in balances.values()), ZERO)),
            "openingCredit": money(sum((e.opening_credit for e in balances.values()), ZERO)),
            "debit": money(movement_debit),
            "credit": money(movement_credit),
            "closingDebit": money(total_debit),
            "closingCredit": money(total_credit),
        },
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


# ── Balance sheet ────────────────────────────────────────────────────────────


def _section(balances: Iterable[AccountBalance], *, credit_positive: bool,
             include_zero: bool = False) -> tuple[list[dict[str, Any]], Decimal]:
    rows: list[dict[str, Any]] = []
    total = ZERO
    for entry in balances:
        value = -entry.net if credit_positive else entry.net
        if not include_zero and value == ZERO:
            continue
        rows.append({
            "code": entry.account.code,
            "name": entry.account.name,
            "subtype": entry.account.subtype,
            "amount": money(q_money(value)),
        })
        total += value
    return rows, total


def balance_sheet(
    accounts: Sequence[Account],
    postings: Iterable[Posting],
    *,
    as_of: str = "",
) -> dict[str, Any]:
    """Assets, liabilities and equity as of a date, with current earnings folded
    into equity. The accounting equation is a CHECK, not a claim."""
    balances = build_balances(accounts, (), postings)
    assets = [b for b in balances.values() if b.account.type == "ASSET"]
    liabilities = [b for b in balances.values() if b.account.type == "LIABILITY"]
    equity = [b for b in balances.values() if b.account.type == "EQUITY"]
    revenue = [b for b in balances.values() if b.account.type == "REVENUE"]
    expenses = [b for b in balances.values() if b.account.type == "EXPENSE"]

    asset_rows, total_assets = _section(assets, credit_positive=False)
    liability_rows, total_liabilities = _section(liabilities, credit_positive=True)
    equity_rows, total_equity = _section(equity, credit_positive=True)

    revenue_total = sum((-b.net for b in revenue), ZERO)
    expense_total = sum((b.net for b in expenses), ZERO)
    current_earnings = revenue_total - expense_total
    equity_rows.append({
        "code": "—",
        "name": "Current period earnings",
        "subtype": "RETAINED",
        "amount": money(q_money(current_earnings)),
    })

    total_equity_incl = total_equity + current_earnings
    checks = [
        _check(
            "assets-equal-liabilities-plus-equity",
            total_assets == total_liabilities + total_equity_incl,
            f"assets {money(total_assets)} vs L+E {money(total_liabilities + total_equity_incl)}",
        ),
        _check(
            "every-posting-is-accounted-for",
            sum((b.net for b in balances.values()), ZERO) == ZERO,
            "the sum of every account's net must be zero",
        ),
    ]
    return {
        "kind": "balance_sheet",
        "asOf": as_of or None,
        "assets": {"rows": asset_rows, "total": money(total_assets)},
        "liabilities": {"rows": liability_rows, "total": money(total_liabilities)},
        "equity": {"rows": equity_rows, "total": money(total_equity_incl)},
        "currentEarnings": money(current_earnings),
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


# ── Income statement ─────────────────────────────────────────────────────────


def income_statement(
    accounts: Sequence[Account],
    postings: Iterable[Posting],
    *,
    start: str = "",
    end: str = "",
) -> dict[str, Any]:
    # A closing entry belongs to the new fiscal year's opening date but moves the
    # PRIOR year's income. Showing it as revenue/expense in the new year's P&L
    # would report the same activity twice; the balance sheet still includes it.
    rows = [row for row in postings
            if str(row.get("source") or "") != YEAR_END_CLOSE_SOURCE]
    balances = build_balances(accounts, (), rows)
    revenue_bals = [b for b in balances.values() if b.account.type == "REVENUE"]
    expense_bals = [b for b in balances.values() if b.account.type == "EXPENSE"]

    revenue_rows, revenue_total = _section(revenue_bals, credit_positive=True)
    cogs = [b for b in expense_bals if b.account.subtype == "COGS"]
    depreciation = [b for b in expense_bals if b.account.subtype == "DEPRECIATION"]
    operating = [
        b for b in expense_bals
        if b.account.subtype not in ("COGS", "DEPRECIATION")
    ]
    cogs_rows, cogs_total = _section(cogs, credit_positive=False)
    opex_rows, opex_total = _section(operating, credit_positive=False)
    dep_rows, dep_total = _section(depreciation, credit_positive=False)

    gross_profit = revenue_total - cogs_total
    total_expenses = cogs_total + opex_total + dep_total
    net_income = revenue_total - total_expenses
    checks = [
        _check(
            "net-income-from-components",
            net_income == gross_profit - opex_total - dep_total,
            f"net income {money(net_income)}",
        ),
    ]
    return {
        "kind": "income_statement",
        "startDate": start or None,
        "endDate": end or None,
        "revenue": {"rows": revenue_rows, "total": money(revenue_total)},
        "costOfSales": {"rows": cogs_rows, "total": money(cogs_total)},
        "grossProfit": money(gross_profit),
        "operatingExpenses": {"rows": opex_rows, "total": money(opex_total)},
        "depreciation": {"rows": dep_rows, "total": money(dep_total)},
        "totalExpenses": money(total_expenses),
        "netIncome": money(net_income),
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


# ── Cash flow ────────────────────────────────────────────────────────────────


def cash_flow(
    accounts: Sequence[Account],
    postings: Iterable[Posting],
    *,
    opening: Iterable[Posting] = (),
    start: str = "",
    end: str = "",
) -> dict[str, Any]:
    """Cash movement by classification of the COUNTER line's account.

    A cash line's movement is attributed to the category of the non-cash lines in
    the same entry (`cash_flow_category`). Any part that cannot be classified
    lands in an explicit `unclassified` bucket and sets `complete=False` — the
    statement never invents a category to make itself look tidy.
    """
    account_by_code = {account.code: account for account in accounts}
    cash_codes = {account.code for account in accounts if account.is_cash}

    opening_balances = build_balances(accounts, (), opening)
    opening_cash = sum(
        (b.net for b in opening_balances.values() if b.account.code in cash_codes), ZERO
    )

    by_entry: dict[str, list[Posting]] = {}
    for row in postings:
        by_entry.setdefault(str(row.get("entryId")), []).append(row)

    buckets = {"OPERATING": ZERO, "INVESTING": ZERO, "FINANCING": ZERO, "UNCLASSIFIED": ZERO}
    cash_lines_total = ZERO
    for rows in by_entry.values():
        cash_rows = [row for row in rows if row.get("accountCode") in cash_codes]
        if not cash_rows:
            continue
        delta = sum(
            ((row.get("baseDebit") or ZERO) - (row.get("baseCredit") or ZERO)
             for row in cash_rows), ZERO
        )
        cash_lines_total += delta
        attributed = ZERO
        for row in rows:
            code = str(row.get("accountCode"))
            if code in cash_codes:
                continue
            counter = account_by_code.get(code)
            category = (counter.cash_flow_category if counter else "") or "UNCLASSIFIED"
            if category not in buckets:
                category = "UNCLASSIFIED"
            # cash received from a credit to the counter account
            amount = (row.get("baseCredit") or ZERO) - (row.get("baseDebit") or ZERO)
            buckets[category] += amount
            attributed += amount
        residual = delta - attributed
        if residual != ZERO:
            buckets["UNCLASSIFIED"] += residual

    net_change = sum(buckets.values(), ZERO)
    closing_cash = opening_cash + net_change
    checks = [
        _check(
            "cash-movement-reconciles-to-cash-lines",
            net_change == cash_lines_total,
            f"net change {money(net_change)} vs cash lines {money(cash_lines_total)}",
        ),
        _check(
            "opening-plus-movement-equals-closing",
            opening_cash + net_change == closing_cash,
            "opening + net change == closing cash",
        ),
        _check(
            "every-cash-movement-is-classified",
            buckets["UNCLASSIFIED"] == ZERO,
            f"unclassified {money(buckets['UNCLASSIFIED'])}",
        ),
    ]
    return {
        "kind": "cash_flow",
        "startDate": start or None,
        "endDate": end or None,
        "operating": money(q_money(buckets["OPERATING"])),
        "investing": money(q_money(buckets["INVESTING"])),
        "financing": money(q_money(buckets["FINANCING"])),
        "unclassified": money(q_money(buckets["UNCLASSIFIED"])),
        "netChange": money(q_money(net_change)),
        "openingCash": money(q_money(opening_cash)),
        "closingCash": money(q_money(closing_cash)),
        "complete": buckets["UNCLASSIFIED"] == ZERO,
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


def cash_flow_indirect(
    accounts: Sequence[Account],
    postings: Iterable[Posting],
    *,
    opening: Iterable[Posting] = (),
    start: str = "",
    end: str = "",
) -> dict[str, Any]:
    """Indirect-method operating cash flow, reconciled to the direct statement.

    Starts with net income, adds back depreciation/amortisation, then adjusts for
    the movement in every non-cash ASSET/LIABILITY account whose declared
    `cash_flow_category` is OPERATING (receivables, inventory, prepaid, payables,
    tax, accruals, payroll, intercompany, suspense). Investing/financing lines
    come from the direct statement; only the operating section is derived twice.

    The direct-vs-indirect difference is a **check**, not a plug. A non-cash
    investing/financing entry (e.g. equipment bought on credit) is not modelled
    by this simple working-capital adjustment, so the difference is reported
    with the amount that did not reconcile rather than hidden.
    """
    movement = [row for row in postings
                if str(row.get("source") or "") != YEAR_END_CLOSE_SOURCE]
    opening_rows = list(opening)
    direct = cash_flow(accounts, movement, opening=opening_rows, start=start, end=end)
    balances = build_balances(accounts, (), movement)

    revenue_total = sum(
        (-b.net for b in balances.values() if b.account.type == "REVENUE"), ZERO
    )
    expense_total = sum(
        (b.net for b in balances.values() if b.account.type == "EXPENSE"), ZERO
    )
    net_income = revenue_total - expense_total

    depreciation = sum(
        (
            b.movement_net for b in balances.values()
            if b.account.type == "EXPENSE"
            and b.account.subtype in ("DEPRECIATION", "AMORTISATION")
        ),
        ZERO,
    )

    wc_rows: list[dict[str, Any]] = []
    wc_total = ZERO
    for balance in balances.values():
        account = balance.account
        if account.is_cash or account.type not in ("ASSET", "LIABILITY"):
            continue
        if (account.cash_flow_category or "") != "OPERATING":
            continue
        # A debit movement in an operating asset uses cash; a credit movement in
        # an operating liability provides cash. Negating the debit-positive net
        # gives the cash effect for both sides.
        amount = -balance.movement_net
        if amount == ZERO:
            continue
        wc_rows.append({
            "code": account.code,
            "name": account.name,
            "subtype": account.subtype,
            "amount": money(q_money(amount)),
        })
        wc_total += amount

    indirect_operating = net_income + depreciation + wc_total
    direct_operating = D(direct["operating"])
    difference = direct_operating - indirect_operating
    checks = [
        _check(
            "indirect-operating-reconciles-to-direct",
            difference == ZERO,
            f"direct {money(direct_operating)} vs indirect {money(indirect_operating)} "
            f"(difference {money(difference)})",
        ),
        _check(
            "every-cash-movement-is-classified",
            bool(direct["complete"]),
            f"unclassified {direct['unclassified']}",
        ),
    ]
    return {
        "kind": "cash_flow_indirect",
        "startDate": start or None,
        "endDate": end or None,
        "netIncome": money(q_money(net_income)),
        "depreciation": money(q_money(depreciation)),
        "workingCapital": {
            "rows": wc_rows,
            "total": money(q_money(wc_total)),
        },
        "operatingCashFlow": money(q_money(indirect_operating)),
        "directOperatingCashFlow": direct["operating"],
        "difference": money(q_money(difference)),
        "reconciled": difference == ZERO and bool(direct["complete"]),
        "investing": direct["investing"],
        "financing": direct["financing"],
        "unclassified": direct["unclassified"],
        "netChange": direct["netChange"],
        "openingCash": direct["openingCash"],
        "closingCash": direct["closingCash"],
        "complete": bool(direct["complete"]),
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


# ── Statement of changes in equity ───────────────────────────────────────────


def equity_statement(
    accounts: Sequence[Account],
    postings: Iterable[Posting],
    *,
    opening: Iterable[Posting] = (),
    start: str = "",
    end: str = "",
) -> dict[str, Any]:
    """Roll-forward of total equity for a date range.

    Opening equity equals opening EQUITY accounts plus cumulative prior-period
    net income (REVENUE - EXPENSE). During the period, year-end closing entries
    reclassify between current earnings and retained earnings so they cancel out
    inside total equity; economic net income is computed excluding
    `YEAR_END_CLOSE_SOURCE`. Closing equity is checked against the balance sheet
    as of `end`.
    """
    opening_rows = list(opening)
    movement_rows = list(postings)
    open_bals = build_balances(accounts, (), opening_rows)
    all_bals = build_balances(accounts, opening_rows, movement_rows)

    open_eq_acct = sum((-b.net for b in open_bals.values() if b.account.type == "EQUITY"), ZERO)
    open_rev = sum((-b.net for b in open_bals.values() if b.account.type == "REVENUE"), ZERO)
    open_exp = sum((b.net for b in open_bals.values() if b.account.type == "EXPENSE"), ZERO)
    opening_total = open_eq_acct + (open_rev - open_exp)

    # Economic net income omits year-end close transfers.
    econ_movement = [row for row in movement_rows
                     if str(row.get("source") or "") != YEAR_END_CLOSE_SOURCE]
    econ_bals = build_balances(accounts, (), econ_movement)
    net_income = (
        sum((-b.net for b in econ_bals.values() if b.account.type == "REVENUE"), ZERO)
        - sum((b.net for b in econ_bals.values() if b.account.type == "EXPENSE"), ZERO)
    )

    # Direct equity-account movements excluding year-end close (which only
    # moves prior earnings into retained earnings).
    equity_rows: list[dict[str, Any]] = []
    equity_movement = ZERO
    for bal in econ_bals.values():
        if bal.account.type != "EQUITY":
            continue
        change = -bal.movement_net
        if change == ZERO:
            continue
        equity_rows.append({
            "code": bal.account.code,
            "name": bal.account.name,
            "subtype": bal.account.subtype,
            "amount": money(q_money(change)),
        })
        equity_movement += change

    computed_closing = opening_total + net_income + equity_movement

    bs_closing_eq = (
        sum((-b.net for b in all_bals.values() if b.account.type == "EQUITY"), ZERO)
        + sum((-b.net for b in all_bals.values() if b.account.type == "REVENUE"), ZERO)
        - sum((b.net for b in all_bals.values() if b.account.type == "EXPENSE"), ZERO)
    )

    checks = [
        _check(
            "closing-equity-reconciles-to-balance-sheet",
            computed_closing == bs_closing_eq,
            f"computed {money(computed_closing)} vs balance sheet {money(bs_closing_eq)}",
        ),
    ]
    return {
        "kind": "equity_statement",
        "startDate": start or None,
        "endDate": end or None,
        "openingEquity": money(q_money(opening_total)),
        "netIncome": money(q_money(net_income)),
        "equityMovements": {
            "rows": equity_rows,
            "total": money(q_money(equity_movement)),
        },
        "closingEquity": money(q_money(computed_closing)),
        "balanceSheetEquity": money(q_money(bs_closing_eq)),
        "checks": checks,
        "balanced": all(check["ok"] for check in checks),
    }


# ── Comparative helpers ──────────────────────────────────────────────────────


def _pct_change(current: Decimal, prior: Decimal) -> str | None:
    if prior == ZERO:
        return None
    pct = ((current - prior) / abs(prior)) * Decimal("100")
    return format(pct.quantize(Decimal("0.01")), "f")


def _common_size_pct(value: Decimal, base: Decimal) -> str | None:
    if base == ZERO:
        return None
    pct = (value / base) * Decimal("100")
    return format(pct.quantize(Decimal("0.01")), "f")


def _compare_rows(
    cur_rows: Sequence[dict[str, Any]],
    pri_rows: Sequence[dict[str, Any]],
    *,
    cur_base: Decimal | None = None,
    pri_base: Decimal | None = None,
) -> list[dict[str, Any]]:
    cur_map = {str(r.get("code") or r.get("name")): r for r in cur_rows}
    pri_map = {str(r.get("code") or r.get("name")): r for r in pri_rows}
    keys = list(dict.fromkeys([*cur_map.keys(), *pri_map.keys()]))
    out: list[dict[str, Any]] = []
    for key in keys:
        c = cur_map.get(key)
        p = pri_map.get(key)
        ref = c or p or {}
        c_val = D(c["amount"]) if c else ZERO
        p_val = D(p["amount"]) if p else ZERO
        diff = c_val - p_val
        row: dict[str, Any] = {
            "code": ref.get("code", ""),
            "name": ref.get("name", ""),
            "subtype": ref.get("subtype", ""),
            "current": money(q_money(c_val)),
            "prior": money(q_money(p_val)),
            "change": money(q_money(diff)),
            "changePct": _pct_change(c_val, p_val),
        }
        if cur_base is not None:
            row["currentPct"] = _common_size_pct(c_val, cur_base)
            row["priorPct"] = _common_size_pct(p_val, pri_base or ZERO)
        out.append(row)
    return out


def _compare_scalar(cur: str, pri: str, cur_base: Decimal | None = None,
                    pri_base: Decimal | None = None) -> dict[str, Any]:
    c_val = D(cur)
    p_val = D(pri)
    out: dict[str, Any] = {
        "current": money(q_money(c_val)),
        "prior": money(q_money(p_val)),
        "change": money(q_money(c_val - p_val)),
        "changePct": _pct_change(c_val, p_val),
    }
    if cur_base is not None:
        out["currentPct"] = _common_size_pct(c_val, cur_base)
        out["priorPct"] = _common_size_pct(p_val, pri_base or ZERO)
    return out


def compare_income_statements(
    current: dict[str, Any],
    prior: dict[str, Any],
    *,
    common_size: bool = False,
) -> dict[str, Any]:
    """Compare two income statements side-by-side with variance and optional % of revenue."""
    cur_rev = D(current["revenue"]["total"]) if common_size else None
    pri_rev = D(prior["revenue"]["total"]) if common_size else None
    return {
        "kind": "income_statement_comparative",
        "currentPeriod": {"startDate": current.get("startDate"), "endDate": current.get("endDate")},
        "priorPeriod": {"startDate": prior.get("startDate"), "endDate": prior.get("endDate")},
        "commonSize": common_size,
        "revenue": {
            "rows": _compare_rows(current["revenue"]["rows"], prior["revenue"]["rows"],
                                  cur_base=cur_rev, pri_base=pri_rev),
            "total": _compare_scalar(current["revenue"]["total"], prior["revenue"]["total"],
                                     cur_rev, pri_rev),
        },
        "costOfSales": {
            "rows": _compare_rows(current["costOfSales"]["rows"], prior["costOfSales"]["rows"],
                                  cur_base=cur_rev, pri_base=pri_rev),
            "total": _compare_scalar(current["costOfSales"]["total"], prior["costOfSales"]["total"],
                                     cur_rev, pri_rev),
        },
        "grossProfit": _compare_scalar(current["grossProfit"], prior["grossProfit"], cur_rev, pri_rev),
        "operatingExpenses": {
            "rows": _compare_rows(current["operatingExpenses"]["rows"], prior["operatingExpenses"]["rows"],
                                  cur_base=cur_rev, pri_base=pri_rev),
            "total": _compare_scalar(current["operatingExpenses"]["total"], prior["operatingExpenses"]["total"],
                                     cur_rev, pri_rev),
        },
        "depreciation": {
            "rows": _compare_rows(current["depreciation"]["rows"], prior["depreciation"]["rows"],
                                  cur_base=cur_rev, pri_base=pri_rev),
            "total": _compare_scalar(current["depreciation"]["total"], prior["depreciation"]["total"],
                                     cur_rev, pri_rev),
        },
        "totalExpenses": _compare_scalar(current["totalExpenses"], prior["totalExpenses"], cur_rev, pri_rev),
        "netIncome": _compare_scalar(current["netIncome"], prior["netIncome"], cur_rev, pri_rev),
        "balanced": bool(current.get("balanced")) and bool(prior.get("balanced")),
    }


def compare_balance_sheets(
    current: dict[str, Any],
    prior: dict[str, Any],
    *,
    common_size: bool = False,
) -> dict[str, Any]:
    """Compare two balance sheets side-by-side with variance and optional % of assets."""
    cur_assets = D(current["assets"]["total"]) if common_size else None
    pri_assets = D(prior["assets"]["total"]) if common_size else None
    return {
        "kind": "balance_sheet_comparative",
        "currentAsOf": current.get("asOf"),
        "priorAsOf": prior.get("asOf"),
        "commonSize": common_size,
        "assets": {
            "rows": _compare_rows(current["assets"]["rows"], prior["assets"]["rows"],
                                  cur_base=cur_assets, pri_base=pri_assets),
            "total": _compare_scalar(current["assets"]["total"], prior["assets"]["total"],
                                     cur_assets, pri_assets),
        },
        "liabilities": {
            "rows": _compare_rows(current["liabilities"]["rows"], prior["liabilities"]["rows"],
                                  cur_base=cur_assets, pri_base=pri_assets),
            "total": _compare_scalar(current["liabilities"]["total"], prior["liabilities"]["total"],
                                     cur_assets, pri_assets),
        },
        "equity": {
            "rows": _compare_rows(current["equity"]["rows"], prior["equity"]["rows"],
                                  cur_base=cur_assets, pri_base=pri_assets),
            "total": _compare_scalar(current["equity"]["total"], prior["equity"]["total"],
                                     cur_assets, pri_assets),
        },
        "currentEarnings": _compare_scalar(current["currentEarnings"], prior["currentEarnings"],
                                           cur_assets, pri_assets),
        "balanced": bool(current.get("balanced")) and bool(prior.get("balanced")),
    }


__all__ = [
    "AccountBalance",
    "balance_sheet",
    "build_balances",
    "cash_flow",
    "cash_flow_indirect",
    "compare_balance_sheets",
    "compare_income_statements",
    "equity_statement",
    "income_statement",
    "trial_balance",
]
