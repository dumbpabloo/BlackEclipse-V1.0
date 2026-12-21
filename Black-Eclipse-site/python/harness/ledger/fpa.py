"""Phase 5 FP&A: 13-week direct cash forecast, KPI ratios, and anomaly scanning.

Pure, exact-`Decimal` analytics. Zero fabricated numbers: ratios whose
denominator is zero or whose required input is omitted return `None`, never
`0` or `inf`.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from statistics import median
from typing import Any, Optional, Sequence

from .money import D, ZERO, q_money


def _ratio(num: Optional[Decimal], den: Optional[Decimal], *, pct: bool = False) -> Optional[str]:
    if num is None or den is None or den == ZERO:
        return None
    val = (num / den) * (Decimal("100") if pct else Decimal("1"))
    return format(val.quantize(Decimal("0.01")), "f")


def forecast_13_week_cash(
    *,
    opening_cash: str | Decimal,
    start_date: str,
    events: Sequence[dict[str, Any]],
    weeks: int = 13,
    min_cash_threshold: str | Decimal = "0.00",
) -> dict[str, Any]:
    """Build a rolling weekly direct cash-flow forecast (default 13 weeks).

    Each event carries `{date, amount, label?, category?}` where positive
    amount is inflow and negative amount is outflow. Events outside the
    horizon are counted in `outsideHorizonCount` and never silently dropped.
    """
    start = date.fromisoformat(str(start_date)[:10])
    num_weeks = max(1, min(int(weeks), 52))
    horizon_end = start + timedelta(days=num_weeks * 7 - 1)
    floor = q_money(D(min_cash_threshold))

    buckets = [
        {
            "week": i + 1,
            "startDate": (start + timedelta(days=i * 7)).isoformat(),
            "endDate": (start + timedelta(days=i * 7 + 6)).isoformat(),
            "inflows": ZERO,
            "outflows": ZERO,
            "net": ZERO,
            "closingCash": ZERO,
            "belowFloor": False,
        }
        for i in range(num_weeks)
    ]

    outside = 0
    for ev in events:
        when_raw = str(ev.get("date") or "")[:10]
        if not when_raw:
            outside += 1
            continue
        when = date.fromisoformat(when_raw)
        if when < start or when > horizon_end:
            outside += 1
            continue
        idx = (when - start).days // 7
        amt = q_money(D(ev.get("amount") or "0"))
        if amt >= ZERO:
            buckets[idx]["inflows"] = q_money(buckets[idx]["inflows"] + amt)
        else:
            buckets[idx]["outflows"] = q_money(buckets[idx]["outflows"] + abs(amt))

    running = q_money(D(opening_cash))
    min_cash = running
    min_week = 0
    breaches: list[int] = []

    rows: list[dict[str, Any]] = []
    for b in buckets:
        net = q_money(b["inflows"] - b["outflows"])
        running = q_money(running + net)
        below = running < floor
        if below:
            breaches.append(b["week"])
        if running < min_cash:
            min_cash = running
            min_week = b["week"]
        rows.append({
            "week": b["week"],
            "startDate": b["startDate"],
            "endDate": b["endDate"],
            "inflows": f"{b['inflows']:f}",
            "outflows": f"{b['outflows']:f}",
            "net": f"{net:f}",
            "closingCash": f"{running:f}",
            "belowFloor": below,
        })

    return {
        "kind": "cash_forecast_13w",
        "startDate": start.isoformat(),
        "endDate": horizon_end.isoformat(),
        "weeks": num_weeks,
        "openingCash": f"{q_money(D(opening_cash)):f}",
        "closingCash": f"{running:f}",
        "minCash": f"{min_cash:f}",
        "minCashWeek": min_week,
        "minCashFloor": f"{floor:f}",
        "floorBreachWeeks": breaches,
        "outsideHorizonCount": outside,
        "rows": rows,
    }


def compute_kpis(
    balance_sheet: dict[str, Any],
    income_statement: dict[str, Any],
    *,
    current_assets: Optional[str | Decimal] = None,
    current_liabilities: Optional[str | Decimal] = None,
    inventory: Optional[str | Decimal] = None,
    cash: Optional[str | Decimal] = None,
    accounts_receivable: Optional[str | Decimal] = None,
    accounts_payable: Optional[str | Decimal] = None,
    days_in_period: int = 30,
) -> dict[str, Any]:
    """Compute core financial ratios & KPIs; missing/zero denominators yield None."""
    assets = D((balance_sheet.get("assets") or {}).get("total") or "0")
    liabilities = D((balance_sheet.get("liabilities") or {}).get("total") or "0")
    equity = D((balance_sheet.get("equity") or {}).get("total") or "0")

    revenue = D((income_statement.get("revenue") or {}).get("total") or "0")
    cogs = D((income_statement.get("costOfSales") or {}).get("total") or "0")
    gross_profit = D(income_statement.get("grossProfit") or "0")
    opex = D((income_statement.get("operatingExpenses") or {}).get("total") or "0")
    net_income = D(income_statement.get("netIncome") or "0")
    operating_income = gross_profit - opex

    ca = D(current_assets) if current_assets is not None else None
    cl = D(current_liabilities) if current_liabilities is not None else None
    inv = D(inventory) if inventory is not None else None
    csh = D(cash) if cash is not None else None
    ar = D(accounts_receivable) if accounts_receivable is not None else None
    ap = D(accounts_payable) if accounts_payable is not None else None
    days = Decimal(max(1, int(days_in_period)))

    quick_num = (ca - (inv or ZERO)) if ca is not None else None
    dso = _ratio(ar * days, revenue) if ar is not None else None
    dpo = _ratio(ap * days, cogs) if ap is not None else None
    dio = _ratio(inv * days, cogs) if inv is not None else None

    return {
        "liquidity": {
            "currentRatio": _ratio(ca, cl),
            "quickRatio": _ratio(quick_num, cl),
            "cashRatio": _ratio(csh, cl),
        },
        "profitability": {
            "grossMarginPct": _ratio(gross_profit, revenue, pct=True),
            "operatingMarginPct": _ratio(operating_income, revenue, pct=True),
            "netMarginPct": _ratio(net_income, revenue, pct=True),
            "roaPct": _ratio(net_income, assets, pct=True),
            "roePct": _ratio(net_income, equity, pct=True),
        },
        "leverage": {
            "debtToEquity": _ratio(liabilities, equity),
            "debtToAssets": _ratio(liabilities, assets),
        },
        "efficiency": {
            "dsoDays": dso,
            "dpoDays": dpo,
            "dioDays": dio,
        },
    }


def scan_anomalies(
    entries: Sequence[dict[str, Any]],
    *,
    round_number_threshold: str | Decimal = "1000.00",
    spike_multiplier: str | Decimal = "3.0",
) -> dict[str, Any]:
    """Deterministic pre-close anomaly scanner over posted journal entries."""
    findings: list[dict[str, Any]] = []
    round_thr = D(round_number_threshold)
    spike_mult = D(spike_multiplier)

    seen_sig: dict[tuple[str, str, str], str] = {}
    amounts_by_source: dict[str, list[Decimal]] = {}

    for entry in entries:
        eid = str(entry.get("id") or "")
        when_raw = str(entry.get("entryDate") or entry.get("entry_date") or "")[:10]
        memo = str(entry.get("memo") or "").strip()
        source = str(entry.get("source") or "manual").strip().lower()
        total = q_money(D(entry.get("totalDebit") or entry.get("total") or "0"))

        amounts_by_source.setdefault(source, []).append(total)

        # 1. Duplicate signature: same date + total + non-empty memo
        if memo:
            sig = (when_raw, f"{total:f}", memo.lower())
            if sig in seen_sig:
                findings.append({
                    "code": "POSSIBLE_DUPLICATE",
                    "severity": "warning",
                    "entryId": eid,
                    "detail": f"Matches entry {seen_sig[sig]} ({when_raw}, {total:f}, {memo!r})",
                })
            else:
                seen_sig[sig] = eid

        # 2. Manual weekend posting
        if source == "manual" and when_raw:
            try:
                if date.fromisoformat(when_raw).weekday() >= 5:
                    findings.append({
                        "code": "WEEKEND_MANUAL_POSTING",
                        "severity": "info",
                        "entryId": eid,
                        "detail": f"Manual entry posted on weekend date {when_raw}",
                    })
            except ValueError:
                pass

        # 3. Large round-number manual entry
        if source == "manual" and total >= round_thr and (total % Decimal("100")) == ZERO:
            findings.append({
                "code": "LARGE_ROUND_NUMBER",
                "severity": "info",
                "entryId": eid,
                "detail": f"Manual round-number entry of {total:f}",
            })

    # 4. Statistical spike vs source median (requires >= 3 entries in source)
    for source, vals in amounts_by_source.items():
        if len(vals) < 3:
            continue
        med = Decimal(str(median([float(v) for v in vals])))
        if med <= ZERO:
            continue
        cutoff = med * spike_mult
        for entry in entries:
            if str(entry.get("source") or "manual").strip().lower() != source:
                continue
            total = q_money(D(entry.get("totalDebit") or entry.get("total") or "0"))
            if total >= cutoff:
                findings.append({
                    "code": "AMOUNT_SPIKE",
                    "severity": "warning",
                    "entryId": str(entry.get("id") or ""),
                    "detail": f"Amount {total:f} is >= {spike_mult}x median ({med:f}) for source {source!r}",
                })

    return {
        "entryCount": len(entries),
        "findingCount": len(findings),
        "findings": findings,
    }


__all__ = ["compute_kpis", "forecast_13_week_cash", "scan_anomalies"]
