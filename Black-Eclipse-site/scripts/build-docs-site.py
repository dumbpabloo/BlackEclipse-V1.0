#!/usr/bin/env python
"""Build the public docs site from `docs/site.json` (W23).

Usage:
    python scripts/build-docs-site.py [--source docs] [--out .black-eclipse/docs-site]

The output is a self-contained static site (HTML + one inline stylesheet + a
JSON search index), safe to open offline. Only pages listed in the manifest are
published; nothing under `docs/` is moved or rewritten.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SITE / "python"))

from harness.docs_site.site import build_site, load_manifest  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Build the public Eclipse docs site")
    parser.add_argument("--source", default=str(SITE / "docs"))
    parser.add_argument("--manifest", default=str(SITE / "docs" / "site.json"))
    parser.add_argument("--out", default=str(SITE / ".black-eclipse" / "docs-site"))
    args = parser.parse_args()

    manifest = load_manifest(args.manifest)
    build = build_site(args.source, args.out, manifest)
    for page in build.pages:
        print(f"  {page.slug}.html  {page.title}")
    if build.skipped:
        print(f"skipped (missing/unreadable): {', '.join(build.skipped)}", file=sys.stderr)
    print(f"built {len(build.pages)} page(s) into {build.out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
