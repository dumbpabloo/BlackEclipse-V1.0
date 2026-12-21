"""Agent tools for entity groups, consolidation and exports.

Third and last tool module in the `ledger_*` family (the ledger itself, the AR/AP
subledger, and this). It registers on the SAME registry, and its mutations carry
effect `ledger.write`, so the existing authorizer owns them.
"""

from __future__ import annotations

from typing import Any

from .errors import LedgerError
from .exports import export as _export
from .tools import READ, WRITE, WRITE_EFFECT, _actor, _fail, _guarded, _ledger_id, _service

GROUP_READ_TOOLS = [
    "ledger_group_list",
    "ledger_consolidate",
    "ledger_export",
    "ledger_equity_statement",
    "ledger_compare_statements",
    "ledger_suspense_list",
    "ledger_opening_balances_preview",
    "ledger_audit_package",
]
GROUP_WRITE_TOOLS = [
    "ledger_group_create",
    "ledger_group_add_member",
    "ledger_suspense_reclassify",
    "ledger_opening_balances_commit",
]

GROUP_TOOLS = GROUP_READ_TOOLS + GROUP_WRITE_TOOLS


async def ledger_group_create(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.consolidation.create_group(
            str(args.get("name") or ""),
            base_currency=str(args.get("base_currency") or args.get("baseCurrency") or "USD"),
            owner_id=args.get("owner_id") or getattr(ctx, "user_id", None),
            notes=args.get("notes"),
            actor=getattr(ctx, "user_id", None),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Created group {payload['id']} ({payload['name']}, {payload['baseCurrency']})."
    ), payload


async def ledger_group_add_member(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.consolidation.add_member(
            str(args.get("group_id") or args.get("groupId") or ""),
            str(args.get("ledger_id") or args.get("ledgerId") or ""),
            ownership_pct=args.get("ownership_pct") or args.get("ownershipPct") or "100",
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Added ledger {payload['ledgerId']} to the group at {payload['ownershipPct']}%."
    ), payload


async def ledger_group_list(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    rows = service.consolidation.list_groups(
        args.get("owner_id") or getattr(ctx, "user_id", None)
    )
    lines = [f"{len(rows)} group(s):"]
    for row in rows:
        lines.append(
            f"  {row['id']}  {row['name']}  ({row['baseCurrency']}, "
            f"{len(row.get('members') or [])} member(s))"
        )
    return "\n".join(lines), {"groups": rows}


async def ledger_consolidate(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.consolidation.consolidate(
            str(args.get("group_id") or args.get("groupId") or ""),
            as_of=args.get("as_of") or args.get("asOf"),
            start=args.get("start"),
            rates=args.get("rates") or {},
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    text = (
        f"Consolidation of {payload['groupName']!r} at {payload['asOf']} "
        f"({payload['groupCurrency']}): {payload['status']}."
    )
    if payload.get("balanceSheet"):
        text += (
            f" Assets {payload['balanceSheet']['assets']['total']}, liabilities "
            f"{payload['balanceSheet']['liabilities']['total']}, equity "
            f"{payload['balanceSheet']['equity']['total']}."
        )
    for finding in payload["findings"][:4]:
        text += f"\n  [{finding['severity']}] {finding['code']}: {finding['detail']}"
    return text, payload


async def ledger_export(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = _export(
            service,
            _ledger_id(args),
            fmt=str(args.get("format") or "journal_csv"),
            start=args.get("start"),
            end=args.get("end"),
            limit=int(args.get("limit") or 5000),
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    size = len(payload["content"])
    text = (
        f"Exported {payload['format']} for {payload['ledgerId']}: "
        f"{payload['filename']} ({size} bytes, {payload['entryCount']} entries)."
    )
    if payload.get("warning"):
        text += f" {payload['warning']}"
    return text, payload


async def ledger_equity_statement(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.equity_statement(
            _ledger_id(args), start=args.get("start"), end=args.get("end"),
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Equity statement {payload['startDate']}..{payload['endDate']}: "
        f"opening {payload['openingEquity']}, net income {payload['netIncome']}, "
        f"equity movements {payload['equityMovements']['total']}, "
        f"closing {payload['closingEquity']}."
    ), payload


async def ledger_compare_statements(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    kind = str(args.get("kind") or "income_statement").strip().lower()
    common_size = bool(args.get("common_size", False))
    try:
        if kind == "balance_sheet":
            payload = service.compare_balance_sheets(
                _ledger_id(args),
                as_of=args.get("end") or args.get("as_of"),
                prior_as_of=args.get("prior_end") or args.get("prior_as_of"),
                common_size=common_size,
                actor_id=_actor(ctx),
            )
            text = (
                f"Comparative balance sheet ({payload['priorAsOf']} vs {payload['currentAsOf']}): "
                f"assets {payload['assets']['total']['prior']} → {payload['assets']['total']['current']}."
            )
        else:
            payload = service.compare_income_statements(
                _ledger_id(args),
                start=args.get("start"), end=args.get("end"),
                prior_start=args.get("prior_start"), prior_end=args.get("prior_end"),
                common_size=common_size,
                actor_id=_actor(ctx),
            )
            text = (
                f"Comparative P&L: net income {payload['netIncome']['prior']} → "
                f"{payload['netIncome']['current']} (change {payload['netIncome']['change']})."
            )
    except LedgerError as exc:
        return _fail(exc)
    return text, payload


async def ledger_suspense_list(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.list_suspense(
            _ledger_id(args),
            suspense_account=str(args.get("suspense_account") or "9999"),
            limit=int(args.get("limit") or 200),
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Suspense {payload['accountCode']}: net balance {payload['netBalance']} "
        f"across {payload['itemCount']} line(s)."
    ), payload


async def ledger_suspense_reclassify(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.reclassify_suspense(
            _ledger_id(args),
            entry_date=args.get("entry_date"),
            target_account=str(args.get("target_account") or ""),
            amount=args.get("amount"),
            direction=str(args.get("direction") or ""),
            suspense_account=str(args.get("suspense_account") or "9999"),
            memo=str(args.get("memo") or ""),
            external_id=args.get("external_id"),
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Reclassified {payload['totalDebit']} from suspense in entry "
        f"#{payload['entryNo']} on {payload['entryDate']}."
    ), {"status": "SUCCESS", "entry": payload}


async def ledger_opening_balances_preview(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.preview_opening_balances(
            _ledger_id(args), as_of=args.get("as_of"), lines=args.get("lines") or [],
            memo=str(args.get("memo") or ""), actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Opening balances preview as of {payload['asOf']}: Dr {payload['totalDebit']} / "
        f"Cr {payload['totalCredit']} across {payload['lineCount']} line(s)."
    ), payload


async def ledger_opening_balances_commit(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    service = _service(ctx)
    try:
        payload = service.commit_opening_balances(
            _ledger_id(args), as_of=args.get("as_of"), lines=args.get("lines") or [],
            memo=str(args.get("memo") or ""), actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    verb = "already posted as" if payload.get("duplicate") else "Posted"
    return (
        f"Opening balances {verb} entry #{payload['entryNo']} on {payload['entryDate']}."
    ), {"status": "SUCCESS", "entry": payload}


async def ledger_audit_package(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    from .report_pack import build_audit_package  # noqa: PLC0415

    service = _service(ctx)
    try:
        payload = build_audit_package(
            service,
            _ledger_id(args),
            start=args.get("start"),
            end=args.get("end"),
            limit=int(args.get("limit") or 5000),
            artifact_service=getattr(ctx, "artifact_service", None),
            actor_id=_actor(ctx),
        )
    except LedgerError as exc:
        return _fail(exc)
    return (
        f"Built audit package {payload['filename']} ({payload['byteSize']} bytes, "
        f"sha256 {payload['sha256'][:12]}…, audit status {payload['manifest']['auditStatus']})."
    ), payload


def register_group_tools(registry: Any) -> None:
    from ..tools import ToolDefinition  # noqa: PLC0415

    def _def(name: str, description: str, handler: Any, schema: dict[str, Any],
             permission: str, effect: Any = None, timeout: int = 20_000) -> None:
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema,
            handler=_guarded(handler),
            permission=permission, risk="low" if permission == READ else "medium",
            timeout_ms=timeout, effect=effect,
        ))

    _def("ledger_group_create",
         "Create an entity group (a consolidation scope) in a reporting currency. "
         "A group owns no journal; it aggregates member ledgers.",
         ledger_group_create,
         {"type": "object", "properties": {
             "name": {"type": "string"},
             "base_currency": {"type": "string", "description": "Reporting currency."},
             "notes": {"type": "string"}, "owner_id": {"type": "string"}},
          "required": ["name"]},
         WRITE, WRITE_EFFECT)
    _def("ledger_group_add_member",
         "Add a ledger to a group at an ownership percentage (proportionate "
         "consolidation; there is no non-controlling-interest line).",
         ledger_group_add_member,
         {"type": "object", "properties": {
             "group_id": {"type": "string"}, "ledger_id": {"type": "string"},
             "ownership_pct": {"type": "string", "description": "0 < pct <= 100."}},
          "required": ["group_id", "ledger_id"]},
         WRITE, WRITE_EFFECT)
    _def("ledger_group_list", "List entity groups and their members.",
         ledger_group_list,
         {"type": "object", "properties": {"owner_id": {"type": "string"}}},
         READ)
    _def("ledger_consolidate",
         "Consolidate a group: sum member account nets (scaled by ownership and a "
         "supplied rate per foreign currency), eliminate intercompany pairs by "
         "subtype, and produce consolidated balance sheet + P&L with checks. An "
         "unmatched intercompany balance is reported, never force-balanced.",
         ledger_consolidate,
         {"type": "object", "properties": {
             "group_id": {"type": "string"}, "as_of": {"type": "string"},
             "start": {"type": "string"},
             "rates": {"type": "object",
                       "description": "currency → rate, for members not in the group currency."}},
          "required": ["group_id"]},
         READ)
    _def("ledger_export",
         "Export a ledger as `journal_csv`, `trial_balance_csv`, `json`, `xbrl`, or "
         "`statement_pack_html` (print-ready HTML statement pack). "
         "The XBRL instance is well formed but NOT taxonomy-conformant (no IFRS/GAAP "
         "mapping); SAF-T is refused because its schema is jurisdiction-specific.",
         ledger_export,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "format": {"type": "string",
                        "enum": ["journal_csv", "trial_balance_csv", "json", "xbrl",
                                 "statement_pack_html"]},
             "start": {"type": "string"}, "end": {"type": "string"},
             "limit": {"type": "integer"}},
          "required": ["ledger_id", "format"]},
         READ)
    _def("ledger_equity_statement",
         "Statement of changes in equity for a date range: opening equity + net income + "
         "direct equity movements = closing equity, checked against the balance sheet.",
         ledger_equity_statement,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "start": {"type": "string"}, "end": {"type": "string"}},
          "required": ["ledger_id"]},
         READ)
    _def("ledger_compare_statements",
         "Compare two income statements or balance sheets side-by-side with exact delta, "
         "% change (null when prior is zero), and optional common-size percentages.",
         ledger_compare_statements,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "kind": {"type": "string", "enum": ["income_statement", "balance_sheet"]},
             "start": {"type": "string"}, "end": {"type": "string"},
             "prior_start": {"type": "string"}, "prior_end": {"type": "string"},
             "as_of": {"type": "string"}, "prior_as_of": {"type": "string"},
             "common_size": {"type": "boolean"}},
          "required": ["ledger_id"]},
         READ)
    _def("ledger_suspense_list",
         "List open lines parked in the suspense account (default 9999) and their net balance.",
         ledger_suspense_list,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "suspense_account": {"type": "string"},
             "limit": {"type": "integer"}},
          "required": ["ledger_id"]},
         READ)
    _def("ledger_suspense_reclassify",
         "Clear an amount from suspense to a real account via a balanced journal entry. "
         "Use `direction=DEBIT_EXPENSE` (Dr target / Cr suspense) or "
         "`CREDIT_INCOME` (Dr suspense / Cr target).",
         ledger_suspense_reclassify,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "entry_date": {"type": "string"},
             "target_account": {"type": "string"},
             "amount": {"type": "string"},
             "direction": {"type": "string", "enum": ["DEBIT_EXPENSE", "CREDIT_INCOME"]},
             "suspense_account": {"type": "string"},
             "memo": {"type": "string"},
             "external_id": {"type": "string"}},
          "required": ["ledger_id", "entry_date", "target_account", "amount", "direction"]},
         WRITE, WRITE_EFFECT)
    _def("ledger_opening_balances_preview",
         "Validate a balanced opening-balance trial balance without posting.",
         ledger_opening_balances_preview,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "as_of": {"type": "string"},
             "memo": {"type": "string"},
             "lines": {"type": "array", "minItems": 2, "items": {"type": "object"}}},
          "required": ["ledger_id", "as_of", "lines"]},
         READ)
    _def("ledger_opening_balances_commit",
         "Post balanced opening balances idempotently (`external_id=ob:<as_of>`).",
         ledger_opening_balances_commit,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "as_of": {"type": "string"},
             "memo": {"type": "string"},
             "lines": {"type": "array", "minItems": 2, "items": {"type": "object"}}},
          "required": ["ledger_id", "as_of", "lines"]},
         WRITE, WRITE_EFFECT)
    _def("ledger_audit_package",
         "Build a CPA/audit ZIP bundle (base64) containing the HTML statement pack, "
         "TB & journal CSVs, statements JSON, AR/AP aging, audit log + hash-chain proof, "
         "attachment manifest (+ artifact bytes when readable), and a SHA-256 manifest.",
         ledger_audit_package,
         {"type": "object", "properties": {
             "ledger_id": {"type": "string"},
             "start": {"type": "string"}, "end": {"type": "string"},
             "limit": {"type": "integer"}},
          "required": ["ledger_id"]},
         READ)


__all__ = [
    "GROUP_READ_TOOLS",
    "GROUP_TOOLS",
    "GROUP_WRITE_TOOLS",
    "register_group_tools",
]
