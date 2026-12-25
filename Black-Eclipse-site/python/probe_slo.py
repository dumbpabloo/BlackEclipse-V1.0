"""C7 SLO probe / release-gate CLI.

Run from the repository (the Node wrappers pass the vendored interpreter):

    python/probe_slo.py --probe --out docs/harness/slo-report.json
    python/probe_slo.py --gate

Exit codes: 0 healthy, 1 breach/regression, 2 malformed report or config.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parent
ROOT = PYTHON_DIR.parent
DEFAULT_BUDGETS = ROOT / "docs" / "harness" / "slo-budgets.json"
DEFAULT_BASELINE = ROOT / "docs" / "harness" / "slo-baseline.json"

from harness.observability.gate import GateError, evaluate_gate, load_json  # noqa: E402
from harness.observability.probe import run_probe  # noqa: E402


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _report_from_runs_db(db_path: Path, limit: int = 40) -> dict:
    """Build a real SLO report from `run.timings` rows in `agent-memory.db`."""
    import sqlite3
    from datetime import datetime, timezone

    from harness.run_timings import percentile

    if not db_path.exists():
        raise GateError(f"database not found: {db_path}")
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        rows = conn.execute(
            "SELECT data FROM HarnessEvent WHERE type = 'run.timings' "
            "ORDER BY at DESC LIMIT ?",
            (max(1, int(limit)),),
        ).fetchall()
        counts = conn.execute(
            "SELECT COUNT(*), "
            "SUM(CASE WHEN status IN ('completed','failed','cancelled','interrupted') THEN 1 ELSE 0 END), "
            "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) "
            "FROM HarnessRun"
        ).fetchone()
    except sqlite3.Error as exc:
        raise GateError(f"could not read run timings from {db_path}: {exc}") from exc
    finally:
        conn.close()

    totals: list[float] = []
    ttfts: list[float] = []
    setups: list[float] = []
    for (raw,) in rows:
        try:
            payload = json.loads(raw) if isinstance(raw, str) else {}
        except json.JSONDecodeError:
            continue
        if isinstance(payload.get("totalMs"), (int, float)):
            totals.append(float(payload["totalMs"]))
        if isinstance(payload.get("ttftMs"), (int, float)):
            ttfts.append(float(payload["ttftMs"]))
        if isinstance(payload.get("setupMs"), (int, float)):
            setups.append(float(payload["setupMs"]))

    if not totals:
        raise GateError(f"no run.timings events with totalMs found in {db_path}")

    created = int(counts[0] or 0) if counts else len(totals)
    terminal = int(counts[1] or 0) if counts else len(totals)
    failed = int(counts[2] or 0) if counts else 0

    return {
        "schema": 1,
        "source": "live_runs",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "runs": {
            "created": created,
            "terminal": terminal,
            "failed": failed,
            "sampledTimings": len(totals),
        },
        "latency": {
            "runP50Ms": round(percentile(totals, 50) or 0.0, 2),
            "runP95Ms": round(percentile(totals, 95) or 0.0, 2),
            "ttftP50Ms": round(percentile(ttfts, 50), 2) if ttfts else None,
            "ttftP95Ms": round(percentile(ttfts, 95), 2) if ttfts else None,
            "setupP50Ms": round(percentile(setups, 50), 2) if setups else None,
            "setupP95Ms": round(percentile(setups, 95), 2) if setups else None,
        },
        "resume": {},
        "cost": {},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="C7 observability SLO probe and release gate")
    parser.add_argument("--probe", action="store_true", help="run the deterministic probe")
    parser.add_argument("--gate", action="store_true", help="evaluate budgets and baseline")
    parser.add_argument("--runs", type=int, default=40)
    parser.add_argument("--report", type=Path, help="report JSON to read for --gate")
    parser.add_argument("--from-runs", type=Path, help="derive live SLO report from agent-memory.db run.timings")
    parser.add_argument("--out", type=Path, help="write the probe report here")
    parser.add_argument("--write-report", type=Path, help="write the gated report here")
    parser.add_argument("--budgets", type=Path, default=DEFAULT_BUDGETS)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    args = parser.parse_args(argv)

    if not args.probe and not args.gate and not args.from_runs:
        parser.error("choose --probe, --from-runs and/or --gate")

    if args.from_runs:
        try:
            report = _report_from_runs_db(args.from_runs, limit=args.runs)
        except GateError as exc:
            print(f"[slo-gate] --from-runs error: {exc}", file=sys.stderr)
            return 2
        if args.out:
            _write(args.out, report)
        elif not args.gate:
            print(json.dumps(report, indent=2, sort_keys=True))
            return 0
    elif args.probe:
        report = run_probe(runs=args.runs)
        report["source"] = "synthetic_probe"
        if args.out:
            _write(args.out, report)
        else:
            print(json.dumps(report, indent=2, sort_keys=True))
        if not args.gate:
            return 0
    else:
        if args.report:
            report = load_json(args.report)
        else:
            report = run_probe(runs=args.runs)
            report["source"] = "synthetic_probe"
            print(
                "[slo-gate] NOTE: evaluating synthetic deterministic probe "
                "(not real run.timings); pass --report <path> to gate live latency.",
                file=sys.stderr,
            )

    try:
        budgets = load_json(args.budgets)
        baseline = load_json(args.baseline) if args.baseline.exists() else None
    except GateError as exc:
        print(f"[slo-gate] configuration error: {exc}", file=sys.stderr)
        return 2

    try:
        result = evaluate_gate(report, budgets, baseline)
    except GateError as exc:
        print(f"[slo-gate] invalid report: {exc}", file=sys.stderr)
        return 2

    if args.write_report:
        _write(args.write_report, report)

    print(json.dumps(result.to_dict(), indent=2, sort_keys=True))
    if result.ok:
        print(f"[slo-gate] PASS — {len(result.checks)} check(s)")
        return 0
    print(f"[slo-gate] FAIL — {len(result.failures)} of {len(result.checks)} check(s)", file=sys.stderr)
    for failure in result.failures:
        print(f"  - {failure.name}: {failure.reason}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
