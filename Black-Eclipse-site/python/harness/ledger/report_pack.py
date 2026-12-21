"""Financial statement pack (HTML) and CPA/audit package (ZIP).

Pure stdlib (`zipfile`, `io`, `hashlib`, `base64`, `html`, `json`): zero new
dependencies. Amounts stay exact decimal strings everywhere.

- `render_statement_pack_html` produces a self-contained, print-ready HTML
  financial statement pack (opens in any browser or prints to PDF).
- `build_audit_package` builds a tamper-evident ZIP archive with all four
  primary statements, TB & GL CSVs, AR/AP aging, audit log + hash-chain
  verification result, attachment manifest (+ artifact bytes when readable),
  and a SHA-256 manifest covering every file in the archive.
"""

from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import zipfile
from datetime import datetime, timezone
from typing import Any, Optional

from .errors import UNSUPPORTED_EXPORT, LedgerError
from .exports import _journal_csv, _trial_balance_csv

_MAX_ENTRIES = 5000


def _esc(value: object) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def _rows_html(rows: list[dict[str, Any]], *, show_code: bool = True) -> str:
    if not rows:
        colspan = 3 if show_code else 2
        return f'<tr><td colspan="{colspan}" class="muted">No activity</td></tr>'
    parts: list[str] = []
    for row in rows:
        code_td = f'<td class="mono">{_esc(row.get("code", ""))}</td>' if show_code else ""
        parts.append(
            f"<tr>{code_td}"
            f'<td>{_esc(row.get("name", ""))}</td>'
            f'<td class="num">{_esc(row.get("amount", "0.00"))}</td></tr>'
        )
    return "\n".join(parts)


def _checks_html(checks: list[dict[str, Any]]) -> str:
    if not checks:
        return ""
    items = []
    for chk in checks:
        ok = bool(chk.get("ok"))
        badge = "PASS" if ok else "FAIL"
        cls = "ok" if ok else "fail"
        items.append(
            f'<span class="chk {cls}">[{badge}] {_esc(chk.get("name", ""))}: '
            f'{_esc(chk.get("detail", ""))}</span>'
        )
    return '<div class="checks">' + " ".join(items) + "</div>"


def render_statement_pack_html(
    *,
    ledger: dict[str, Any],
    trial_balance: dict[str, Any],
    balance_sheet: dict[str, Any],
    income_statement: dict[str, Any],
    cash_flow_direct: dict[str, Any],
    cash_flow_indirect: dict[str, Any],
    equity_statement: dict[str, Any],
    ar_aging: Optional[dict[str, Any]] = None,
    ap_aging: Optional[dict[str, Any]] = None,
    audit_verify: Optional[dict[str, Any]] = None,
) -> str:
    """Render a self-contained, print-friendly HTML financial statement pack."""
    name = _esc(ledger.get("name") or ledger.get("id") or "Ledger")
    currency = _esc(ledger.get("baseCurrency") or "USD")
    period_start = _esc(income_statement.get("startDate") or "")
    period_end = _esc(income_statement.get("endDate") or balance_sheet.get("asOf") or "")
    generated = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    audit_status = _esc((audit_verify or {}).get("status") or "UNKNOWN")

    tb_rows = []
    for r in trial_balance.get("rows", []):
        tb_rows.append(
            "<tr>"
            f'<td class="mono">{_esc(r.get("code"))}</td>'
            f'<td>{_esc(r.get("name"))}</td>'
            f'<td>{_esc(r.get("type"))}</td>'
            f'<td class="num">{_esc(r.get("closingDebit"))}</td>'
            f'<td class="num">{_esc(r.get("closingCredit"))}</td>'
            "</tr>"
        )
    tb_totals = trial_balance.get("totals") or {}

    aging_html = ""
    for label, aging in (("Accounts Receivable Aging", ar_aging),
                         ("Accounts Payable Aging", ap_aging)):
        if not aging:
            continue
        b = aging.get("buckets") or {}
        aging_html += (
            f"<section><h2>{_esc(label)}</h2>"
            f'<p class="muted">As of {_esc(aging.get("asOf"))} · Control account '
            f'{_esc(aging.get("controlAccount"))} balance {_esc(aging.get("controlBalance"))} · '
            f'Reconciled: {_esc(aging.get("reconciled"))}</p>'
            "<table><thead><tr><th>Current</th><th>1–30</th><th>31–60</th>"
            "<th>61–90</th><th>90+</th><th>Total Open</th></tr></thead>"
            f'<tbody><tr><td class="num">{_esc(b.get("current", "0.00"))}</td>'
            f'<td class="num">{_esc(b.get("1-30", "0.00"))}</td>'
            f'<td class="num">{_esc(b.get("31-60", "0.00"))}</td>'
            f'<td class="num">{_esc(b.get("61-90", "0.00"))}</td>'
            f'<td class="num">{_esc(b.get("90+", "0.00"))}</td>'
            f'<td class="num"><strong>{_esc(aging.get("openTotal", "0.00"))}</strong></td>'
            "</tr></tbody></table></section>"
        )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{name} — Financial Statement Pack</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; margin: 2rem auto; max-width: 960px; line-height: 1.45; }}
  header {{ border-bottom: 2px solid #111827; padding-bottom: 0.75rem; margin-bottom: 1.5rem; }}
  h1 {{ margin: 0; font-size: 1.5rem; }}
  h2 {{ margin: 1.75rem 0 0.5rem; font-size: 1.1rem; border-bottom: 1px solid #d1d5db; padding-bottom: 0.25rem; }}
  .muted {{ color: #6b7280; font-size: 0.85rem; margin: 0.25rem 0 0.75rem; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 0.875rem; margin-bottom: 0.5rem; }}
  th, td {{ padding: 0.35rem 0.5rem; border-bottom: 1px solid #e5e7eb; text-align: left; }}
  th {{ background: #f9fafb; font-weight: 600; }}
  td.num, th.num {{ text-align: right; font-variant-numeric: tabular-nums; }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.82rem; }}
  tr.total td {{ font-weight: 700; border-top: 1px solid #111827; border-bottom: 2px solid #111827; }}
  .checks {{ display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.4rem 0 1rem; }}
  .chk {{ font-size: 0.75rem; padding: 0.15rem 0.45rem; border-radius: 4px; }}
  .chk.ok {{ background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }}
  .chk.fail {{ background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }}
  @media print {{ body {{ margin: 0.5in; }} section {{ page-break-inside: avoid; }} }}
</style>
</head>
<body>
<header>
  <h1>{name} — Financial Statement Pack</h1>
  <p class="muted">Currency: {currency} · Period: {period_start} to {period_end} · Generated: {generated} · Audit chain: {audit_status}</p>
</header>

<section>
  <h2>Income Statement</h2>
  <table>
    <thead><tr><th>Code</th><th>Account</th><th class="num">Amount ({currency})</th></tr></thead>
    <tbody>
      <tr><td colspan="3"><strong>Revenue</strong></td></tr>
      {_rows_html(income_statement.get("revenue", {}).get("rows", []))}
      <tr class="total"><td></td><td>Total Revenue</td><td class="num">{_esc(income_statement.get("revenue", {}).get("total"))}</td></tr>
      <tr><td colspan="3"><strong>Cost of Sales</strong></td></tr>
      {_rows_html(income_statement.get("costOfSales", {}).get("rows", []))}
      <tr><td></td><td><strong>Gross Profit</strong></td><td class="num"><strong>{_esc(income_statement.get("grossProfit"))}</strong></td></tr>
      <tr><td colspan="3"><strong>Operating Expenses</strong></td></tr>
      {_rows_html(income_statement.get("operatingExpenses", {}).get("rows", []))}
      <tr><td colspan="3"><strong>Depreciation &amp; Amortisation</strong></td></tr>
      {_rows_html(income_statement.get("depreciation", {}).get("rows", []))}
      <tr class="total"><td></td><td>Net Income</td><td class="num">{_esc(income_statement.get("netIncome"))}</td></tr>
    </tbody>
  </table>
  {_checks_html(income_statement.get("checks", []))}
</section>

<section>
  <h2>Balance Sheet (as of {_esc(balance_sheet.get("asOf"))})</h2>
  <table>
    <thead><tr><th>Code</th><th>Account</th><th class="num">Amount ({currency})</th></tr></thead>
    <tbody>
      <tr><td colspan="3"><strong>Assets</strong></td></tr>
      {_rows_html(balance_sheet.get("assets", {}).get("rows", []))}
      <tr class="total"><td></td><td>Total Assets</td><td class="num">{_esc(balance_sheet.get("assets", {}).get("total"))}</td></tr>
      <tr><td colspan="3"><strong>Liabilities</strong></td></tr>
      {_rows_html(balance_sheet.get("liabilities", {}).get("rows", []))}
      <tr><td></td><td><strong>Total Liabilities</strong></td><td class="num"><strong>{_esc(balance_sheet.get("liabilities", {}).get("total"))}</strong></td></tr>
      <tr><td colspan="3"><strong>Equity</strong></td></tr>
      {_rows_html(balance_sheet.get("equity", {}).get("rows", []))}
      <tr class="total"><td></td><td>Total Equity</td><td class="num">{_esc(balance_sheet.get("equity", {}).get("total"))}</td></tr>
    </tbody>
  </table>
  {_checks_html(balance_sheet.get("checks", []))}
</section>

<section>
  <h2>Statement of Changes in Equity</h2>
  <table>
    <thead><tr><th>Code</th><th>Line</th><th class="num">Amount ({currency})</th></tr></thead>
    <tbody>
      <tr><td></td><td>Opening Equity</td><td class="num">{_esc(equity_statement.get("openingEquity"))}</td></tr>
      <tr><td></td><td>Net Income</td><td class="num">{_esc(equity_statement.get("netIncome"))}</td></tr>
      {_rows_html(equity_statement.get("equityMovements", {}).get("rows", []))}
      <tr class="total"><td></td><td>Closing Equity</td><td class="num">{_esc(equity_statement.get("closingEquity"))}</td></tr>
    </tbody>
  </table>
  {_checks_html(equity_statement.get("checks", []))}
</section>

<section>
  <h2>Cash Flow Statement (Direct &amp; Indirect)</h2>
  <table>
    <thead><tr><th>Section</th><th class="num">Direct ({currency})</th><th class="num">Indirect ({currency})</th></tr></thead>
    <tbody>
      <tr><td>Operating</td><td class="num">{_esc(cash_flow_direct.get("operating"))}</td><td class="num">{_esc(cash_flow_indirect.get("operatingCashFlow"))}</td></tr>
      <tr><td>Investing</td><td class="num">{_esc(cash_flow_direct.get("investing"))}</td><td class="num">{_esc(cash_flow_indirect.get("investing"))}</td></tr>
      <tr><td>Financing</td><td class="num">{_esc(cash_flow_direct.get("financing"))}</td><td class="num">{_esc(cash_flow_indirect.get("financing"))}</td></tr>
      <tr><td>Unclassified</td><td class="num">{_esc(cash_flow_direct.get("unclassified"))}</td><td class="num">{_esc(cash_flow_indirect.get("unclassified"))}</td></tr>
      <tr><td>Opening Cash</td><td class="num">{_esc(cash_flow_direct.get("openingCash"))}</td><td class="num">{_esc(cash_flow_indirect.get("openingCash"))}</td></tr>
      <tr class="total"><td>Closing Cash</td><td class="num">{_esc(cash_flow_direct.get("closingCash"))}</td><td class="num">{_esc(cash_flow_indirect.get("closingCash"))}</td></tr>
    </tbody>
  </table>
  {_checks_html(cash_flow_direct.get("checks", []) + cash_flow_indirect.get("checks", []))}
</section>

<section>
  <h2>Trial Balance</h2>
  <table>
    <thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Closing Dr</th><th class="num">Closing Cr</th></tr></thead>
    <tbody>
      {"".join(tb_rows) or '<tr><td colspan="5" class="muted">No balances</td></tr>'}
      <tr class="total"><td colspan="3">Totals</td><td class="num">{_esc(tb_totals.get("closingDebit"))}</td><td class="num">{_esc(tb_totals.get("closingCredit"))}</td></tr>
    </tbody>
  </table>
  {_checks_html(trial_balance.get("checks", []))}
</section>

{aging_html}
<footer class="muted">Generated by Black Eclipse double-entry engine. Amounts are exact decimal strings derived directly from posted entries; no values are estimated or plugged.</footer>
</body>
</html>
"""


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build_audit_package(
    service: Any,
    ledger_id: str,
    *,
    start: object = None,
    end: object = None,
    limit: int = _MAX_ENTRIES,
    artifact_service: Any = None,
    actor_id: Optional[str] = None,
) -> dict[str, Any]:
    """Build a complete CPA/audit ZIP bundle with a SHA-256 manifest."""
    ledger = service._require(ledger_id, actor_id=actor_id)  # noqa: SLF001
    ledger_dict = ledger.to_dict() if hasattr(ledger, "to_dict") else dict(ledger)
    start_iso = str(start)[:10] if start else None
    end_iso = str(end)[:10] if end else None
    if start_iso and end_iso and start_iso > end_iso:
        raise LedgerError(UNSUPPORTED_EXPORT, "`start` is after `end`",
                          {"start": start_iso, "end": end_iso})
    effective_start = start_iso or service.store.first_entry_date(ledger_id) or end_iso
    bound = max(1, min(int(limit or _MAX_ENTRIES), _MAX_ENTRIES))

    accounts = {row["code"]: row for row in service.list_accounts(ledger_id, actor_id=actor_id)}
    entries = service.list_entries(ledger_id, start=start_iso, end=end_iso,
                                   limit=bound, actor_id=actor_id)
    tb = service.trial_balance(ledger_id, as_of=end_iso, start=effective_start, actor_id=actor_id)
    bs = service.balance_sheet(ledger_id, as_of=end_iso, actor_id=actor_id)
    pnl = service.income_statement(ledger_id, start=effective_start, end=end_iso, actor_id=actor_id)
    cf_direct = service.cash_flow(ledger_id, start=effective_start, end=end_iso, actor_id=actor_id)
    cf_indirect = service.cash_flow_indirect(ledger_id, start=effective_start, end=end_iso,
                                             actor_id=actor_id)
    eq = service.equity_statement(ledger_id, start=effective_start, end=end_iso, actor_id=actor_id)
    audit_log = service.audit_log(ledger_id, limit=bound, actor_id=actor_id)
    audit_verify = service.verify_audit(ledger_id, actor_id=actor_id)
    attachments = service.list_attachments(ledger_id, limit=bound, actor_id=actor_id)

    ar_aging: Optional[dict[str, Any]] = None
    ap_aging: Optional[dict[str, Any]] = None
    try:
        ar_aging = service.aging(ledger_id, kind="AR", as_of=end_iso, actor_id=actor_id)
    except LedgerError:
        ar_aging = None
    try:
        ap_aging = service.aging(ledger_id, kind="AP", as_of=end_iso, actor_id=actor_id)
    except LedgerError:
        ap_aging = None

    journal_csv, truncated = _journal_csv(entries, accounts)
    tb_csv = _trial_balance_csv(service, ledger_id, effective_start, end_iso)
    html_pack = render_statement_pack_html(
        ledger=ledger_dict,
        trial_balance=tb,
        balance_sheet=bs,
        income_statement=pnl,
        cash_flow_direct=cf_direct,
        cash_flow_indirect=cf_indirect,
        equity_statement=eq,
        ar_aging=ar_aging,
        ap_aging=ap_aging,
        audit_verify=audit_verify,
    )

    files: dict[str, bytes] = {
        "statement_pack.html": html_pack.encode("utf-8"),
        "trial_balance.csv": tb_csv.encode("utf-8"),
        "journal.csv": journal_csv.encode("utf-8"),
        "statements.json": json.dumps(
            {
                "ledger": ledger_dict,
                "trialBalance": tb,
                "balanceSheet": bs,
                "incomeStatement": pnl,
                "cashFlowDirect": cf_direct,
                "cashFlowIndirect": cf_indirect,
                "equityStatement": eq,
            },
            indent=2, ensure_ascii=False, default=str,
        ).encode("utf-8"),
        "ar_aging.json": json.dumps(ar_aging or {"available": False}, indent=2, default=str).encode("utf-8"),
        "ap_aging.json": json.dumps(ap_aging or {"available": False}, indent=2, default=str).encode("utf-8"),
        "audit_log.json": json.dumps(audit_log, indent=2, default=str).encode("utf-8"),
        "audit_verify.json": json.dumps(audit_verify, indent=2, default=str).encode("utf-8"),
        "attachments_manifest.json": json.dumps(attachments, indent=2, default=str).encode("utf-8"),
    }

    # Include verified attachment bytes when an artifact store is available.
    included_artifacts = 0
    if artifact_service is not None:
        read_fn = getattr(artifact_service, "read_bytes", None)
        if callable(read_fn):
            for att in attachments:
                art_id = str(att.get("artifactId") or "")
                if not art_id:
                    continue
                try:
                    raw = read_fn(art_id)
                except Exception:  # noqa: BLE001 - best-effort evidence bundle
                    continue
                if raw is None:
                    continue
                safe_name = str(att.get("artifactName") or art_id).replace("/", "_").replace("\\", "_")
                files[f"attachments/{art_id}-{safe_name}"] = raw
                included_artifacts += 1

    manifest = {
        "packageVersion": 1,
        "ledgerId": ledger_id,
        "ledgerName": ledger_dict.get("name"),
        "startDate": effective_start,
        "endDate": end_iso,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "entryCount": len(entries),
        "truncated": truncated or len(entries) >= bound,
        "auditStatus": audit_verify.get("status"),
        "attachmentCount": len(attachments),
        "includedArtifactBytes": included_artifacts,
        "files": {name: {"sha256": _sha256(data), "bytes": len(data)}
                  for name, data in sorted(files.items())},
    }
    manifest_bytes = json.dumps(manifest, indent=2, ensure_ascii=False).encode("utf-8")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", manifest_bytes)
        for name, data in sorted(files.items()):
            zf.writestr(name, data)
    zip_bytes = buf.getvalue()

    service.store.audit(
        ledger_id, "AUDIT_PACKAGE_EXPORTED", subject_id=ledger_id, actor=actor_id,
        detail={"entries": len(entries), "files": len(files) + 1,
                "auditStatus": audit_verify.get("status"), "zipBytes": len(zip_bytes)},
    )
    return {
        "ledgerId": ledger_id,
        "filename": f"{ledger_id}-audit-package.zip",
        "contentType": "application/zip",
        "contentBase64": base64.b64encode(zip_bytes).decode("ascii"),
        "byteSize": len(zip_bytes),
        "sha256": _sha256(zip_bytes),
        "manifest": manifest,
    }


__all__ = ["build_audit_package", "render_statement_pack_html"]
