"""W15: the project-workspace file routes the Canvas Files tab reads."""

from __future__ import annotations

import os
import tempfile

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-wsfiles-"), "agent-memory.db"),
)
os.environ.setdefault(
    "HARNESS_WORKSPACES_DIR",
    os.path.join(tempfile.mkdtemp(prefix="be-wsfiles-root-"), "workspaces"),
)

from fastapi.testclient import TestClient  # noqa: E402

from harness.deps import service  # noqa: E402
from harness.main import app  # noqa: E402

client = TestClient(app)


def _project() -> str:
    created = client.post("/projects", json={"name": "W15 dock project"})
    assert created.status_code == 200, created.text
    return created.json()["project"]["id"]


def test_the_workspace_routes_list_and_read_confined_files():
    project_id = _project()
    service.project_workspace.write(project_id, "notes/q3-review.md", "# Q3\nRevenue grew 12%.")
    service.project_workspace.write(project_id, "data/inputs.csv", "period,value\nQ1,1\n")

    listing = client.get(f"/projects/{project_id}/workspace")
    assert listing.status_code == 200, listing.text
    files = listing.json()["files"]
    assert [item["path"] for item in files] == ["data/inputs.csv", "notes/q3-review.md"]
    assert all(item["kind"] == "file" and item["size"] > 0 for item in files)

    read = client.get(f"/projects/{project_id}/workspace/file", params={"path": "notes/q3-review.md"})
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["text"].startswith("# Q3")
    assert body["truncated"] is False


def test_a_prefix_filters_the_listing():
    project_id = _project()
    service.project_workspace.write(project_id, "notes/a.md", "a")
    service.project_workspace.write(project_id, "data/b.csv", "b")
    listing = client.get(f"/projects/{project_id}/workspace", params={"prefix": "notes"})
    assert [item["path"] for item in listing.json()["files"]] == ["notes/a.md"]


def test_path_traversal_and_missing_files_are_refused():
    project_id = _project()
    escaped = client.get(f"/projects/{project_id}/workspace/file", params={"path": "../secret.txt"})
    assert escaped.status_code == 422
    assert escaped.json()["detail"]["code"] == "WORKSPACE_PATH_ESCAPE"

    missing = client.get(f"/projects/{project_id}/workspace/file", params={"path": "notes/none.md"})
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "WORKSPACE_NOT_FOUND"

    unknown_project = client.get("/projects/proj_missing/workspace")
    assert unknown_project.status_code == 404
    assert unknown_project.json()["detail"]["code"] == "PROJECT_NOT_FOUND"


def test_the_write_route_saves_text_through_the_same_workspace_writer():
    project_id = _project()
    service.project_workspace.write(project_id, "notes/plan.md", "old")

    saved = client.post(
        f"/projects/{project_id}/workspace/file",
        json={"path": "notes/plan.md", "text": "new body"},
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["path"] == "notes/plan.md"
    assert body["bytes"] == len("new body")
    assert len(body["sha256"]) == 64

    read = client.get(f"/projects/{project_id}/workspace/file",
                      params={"path": "notes/plan.md"})
    assert read.json()["text"] == "new body"

    # The listing reflects the new size, so the tree and the file agree.
    listing = client.get(f"/projects/{project_id}/workspace")
    assert [item["path"] for item in listing.json()["files"]] == ["notes/plan.md"]
    assert listing.json()["files"][0]["size"] == len("new body")


def test_the_write_route_refuses_traversal_and_unknown_projects():
    project_id = _project()
    escaped = client.post(
        f"/projects/{project_id}/workspace/file",
        json={"path": "../outside.txt", "text": "x"},
    )
    assert escaped.status_code == 422
    assert escaped.json()["detail"]["code"] == "WORKSPACE_PATH_ESCAPE"

    unknown = client.post(
        "/projects/proj_missing/workspace/file",
        json={"path": "notes/a.md", "text": "x"},
    )
    assert unknown.status_code == 404
    assert unknown.json()["detail"]["code"] == "PROJECT_NOT_FOUND"


def test_the_write_route_refuses_an_empty_path():
    project_id = _project()
    refused = client.post(
        f"/projects/{project_id}/workspace/file",
        json={"path": "", "text": "x"},
    )
    assert refused.status_code == 422
