"""Quant strategy registry hygiene (dry-run by default).

Usage (from Black-Eclipse-site/python):

    python scripts/quant_registry_hygiene.py
    python scripts/quant_registry_hygiene.py --apply

The plan clusters strategies by normalized name tokens (Jaccard >= 0.50),
keeps the most-evidenced id per family, and archives the rest. Probes/smoke ids
are always archived. Archiving never deletes: every row and version remains
resolvable with `list_strategies(includeArchived=true)`.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from harness.persistence import AgentMemoryStore  # noqa: E402
from harness.quant.registry_hygiene import apply_backlog, plan_backlog  # noqa: E402
from harness.quant.store import QuantStore  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB = os.path.join(os.path.dirname(ROOT), "agent-memory.db")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=DEFAULT_DB)
    parser.add_argument("--threshold", type=float, default=0.35)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    store = QuantStore(AgentMemoryStore(args.db))
    outcome = (
        apply_backlog(store, threshold=args.threshold)
        if args.apply
        else plan_backlog(store, threshold=args.threshold)
    )
    if args.json:
        print(json.dumps(outcome, indent=2, default=str))
        return 0
    print(
        f"{outcome['strategyCount']} active strategies -> {outcome['familyCount']} families; "
        f"{len(outcome['archive'])} id(s) to archive "
        f"({outcome['redundancy']:.1%} of the active registry)."
    )
    for family in outcome["families"]:
        if family["archived"]:
            print(f"  keep {family['canonical']}: archive {', '.join(family['archived'])}")
    if not args.apply:
        print("dry run; pass --apply to archive")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
