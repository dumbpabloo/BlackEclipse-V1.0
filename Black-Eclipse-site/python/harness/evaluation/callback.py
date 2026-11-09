"""The loopback origin the evaluation lanes call back into.

The front door sets `HARNESS_CALLBACK_URL` (see `scripts/lib/profiles.js`); the
development server is on `3000`, production on `3100`. Hard-coding `3000` in an
evaluation lane silently sends the data bridge and every app-API tool to the
wrong port when the app runs under the production profile — the trials then
measure a dead bridge and the run reports a fake regression. Resolve it once
here, exactly like the runtime does.
"""

from __future__ import annotations

import os


def callback_url() -> str:
    """The app origin for bridge/app-API callbacks (no trailing slash)."""
    return (
        os.environ.get("HARNESS_CALLBACK_URL")
        or f"http://127.0.0.1:{os.environ.get('PORT', '3000')}"
    ).strip().rstrip("/")


__all__ = ["callback_url"]
