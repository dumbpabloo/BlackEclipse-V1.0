"""Shared pytest isolation for the process-wide model runtime.

The model runtime's circuit breaker and rate limiter are intentionally shared
across runs in production. The test suite exercises many failure paths against
the same provider keys, so without resetting that process-wide state a later
test can be refused by a circuit opened by an earlier test. Reset only the
transport-health state; usage/cost history stays intact.

Code indexes are scratch caches. Tests that build a real workspace index would
otherwise write one DB per temp project root into the checkout's
`.black-eclipse/code-index/` (thousands of `ws_tools_*.db` files over a few
weeks). Point both index stores at one temp dir for the whole session; the env
vars are inherited by child processes too, and the dir is removed at exit.
"""

from __future__ import annotations

import atexit
import os
import shutil
import tempfile
from pathlib import Path

import pytest

_INDEX_SCRATCH = Path(tempfile.mkdtemp(prefix="eclipse-test-index-"))
os.environ.setdefault("HARNESS_CODE_INTEL_INDEX_DIR", str(_INDEX_SCRATCH / "code-index"))
os.environ.setdefault("HARNESS_WORKSPACE_INDEX_DIR", str(_INDEX_SCRATCH / "workspace-index"))
# The API tests import `harness.main`, whose service is process-wide and reads
# this path at import time. Another test module can import it during collection,
# BEFORE a test module's own setdefault runs, which made the skills API read the
# real agent-memory.db (and its project-skill history). Pin the test DB once,
# here, before any harness import.
_DB_SCRATCH = Path(tempfile.mkdtemp(prefix="eclipse-test-db-"))
os.environ.setdefault("AGENT_MEMORY_DB_PATH", str(_DB_SCRATCH / "agent-memory.db"))
# The skills registry reads the ECLIPSE-memory store (a different DB), where
# project/installed skills live. Isolate it too, or the API tests read the
# real user's skill history and drift notices.
os.environ.setdefault("ECLIPSE_MEMORY_DB_PATH", str(_DB_SCRATCH / "eclipse-memory.db"))
atexit.register(shutil.rmtree, _INDEX_SCRATCH, True)
atexit.register(shutil.rmtree, _DB_SCRATCH, True)


@pytest.fixture(autouse=True)
def _isolate_model_circuits():
    # The privacy mode is process-wide by design (one app setting for every run)
    # but each test must start from the env default, not a mode a previous test
    # recorded through `build_chat_model(privacy_mode=…)`.
    try:
        from harness.privacy import clear_app_privacy_mode

        clear_app_privacy_mode()
    except Exception:  # noqa: BLE001 - pure module, but never fail isolation
        pass
    try:
        from harness.model_runtime import get_runtime
        from harness.model_runtime.health import CircuitBreaker, HealthManager, RateLimitManager

        runtime = get_runtime()
        runtime.circuit = CircuitBreaker()
        runtime.rate_limits = RateLimitManager()
        runtime.health = HealthManager()
        router = getattr(runtime, "_router", None)
        if router is not None:
            router._circuit = runtime.circuit
            router._rate_limits = runtime.rate_limits
            router._health = runtime.health
    except Exception:  # noqa: BLE001 - runtime may not be importable in a tiny test
        pass
    yield
