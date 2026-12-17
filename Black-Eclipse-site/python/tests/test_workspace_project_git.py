"""Read-only branch/dirty probe for the project footer.

Drives the real workspace router against a real temp git checkout: an approved
root reports its branch and dirty flag, `__default__` reads the server-resolved
default folder, a non-repo is honestly unavailable, and an unknown root is 404.
No branch is ever guessed.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-project-git-"), "agent-memory.db"),
)

pytestmark = pytest.mark.skipif(shutil.which("git") is None, reason="git is not installed")


class _StubStore:
    def __init__(self, roots: dict[str, Path]) -> None:
        self._roots = roots

    def get(self, root_id: str):
        from harness.code.roots import TrustedRoot

        path = self._roots.get(root_id)
        if path is None:
            return None
        return TrustedRoot(
            id=root_id, path=str(path), label=root_id,
            created_at="", last_used_at=None, selected=False,
        )

    def list(self):
        return [self.get(root_id) for root_id in self._roots if self.get(root_id) is not None]


class _StubService:
    def __init__(self, store: _StubStore) -> None:
        self._store = store

    def trusted_root_store(self) -> _StubStore:
        return self._store


def _git(root: Path, *args: str) -> None:
    subprocess.run(
        ["git", *args], cwd=root, check=True,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


@pytest.fixture()
def project_app(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init")
    _git(repo, "checkout", "-b", "work-branch")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "README.md").write_text("hi\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "init")

    plain = tmp_path / "plain"
    plain.mkdir()

    import harness.routers.workspace as ws_router

    store = _StubStore({"root_repo": repo, "root_plain": plain})
    monkeypatch.setattr(ws_router, "service", _StubService(store), raising=False)
    monkeypatch.setenv("BLACK_ECLIPSE_CODE_ROOT", str(repo))
    app = FastAPI()
    app.include_router(ws_router.router)
    return TestClient(app), repo, plain


def test_approved_repo_reports_branch_and_dirty(project_app):
    client, repo, _plain = project_app
    clean = client.get("/workspace/roots/root_repo/git")
    assert clean.status_code == 200
    body = clean.json()
    assert body["available"] is True
    assert body["branch"] == "work-branch"
    assert body["dirty"] is False
    assert body["changes"] == 0

    (repo / "untracked.txt").write_text("new\n", encoding="utf-8")
    (repo / "README.md").write_text("changed\n", encoding="utf-8")
    dirty = client.get("/workspace/roots/root_repo/git").json()
    assert dirty["available"] is True
    assert dirty["dirty"] is True
    assert dirty["changes"] == 2


def test_default_sentinel_reads_the_default_folder(project_app):
    client, _repo, _plain = project_app
    body = client.get("/workspace/roots/__default__/git").json()
    assert body["available"] is True
    assert body["branch"] == "work-branch"
    assert body["changes"] == 0


def test_non_repo_is_honestly_unavailable(project_app):
    client, _repo, _plain = project_app
    body = client.get("/workspace/roots/root_plain/git").json()
    assert body["available"] is False
    assert body["branch"] is None
    assert body["dirty"] is False
    assert body["changes"] == 0
    assert body["reason"]


def test_unknown_root_is_404(project_app):
    client, _repo, _plain = project_app
    resp = client.get("/workspace/roots/root_missing/git")
    assert resp.status_code == 404
