"""The archive lineage tree: recorded facts only, no invented nodes or scores."""

from __future__ import annotations

from harness.self_improvement.archive import build_tree


def _row(state_id, parent=None, utility=None, **extra):
    row = {
        "id": state_id,
        "parentStateId": parent,
        "status": extra.pop("status", "stepping_stone"),
        "utility": utility,
        "visitCount": extra.pop("visitCount", 0),
        "island": extra.pop("island", None),
        "novelty": extra.pop("novelty", None),
        "createdAt": extra.pop("createdAt", "2026-01-01T00:00:00Z"),
    }
    row.update(extra)
    return row


def test_tree_derives_depths_edges_and_the_best_path():
    tree = build_tree([
        _row("root", utility=0.2, status="current"),
        _row("child", parent="root", utility=0.5),
        _row("sibling", parent="root", utility=0.3),
        _row("grandchild", parent="child", utility=0.4),
    ])
    depths = {node["id"]: node["depth"] for node in tree["nodes"]}
    assert depths == {"root": 0, "child": 1, "sibling": 1, "grandchild": 2}
    assert {"from": "child", "to": "grandchild"} in tree["edges"]
    assert tree["bestStateId"] == "child"
    assert tree["bestPath"] == ["child", "root"]
    assert tree["maxDepth"] == 2
    assert tree["measured"] == 4


def test_a_dip_on_the_best_path_is_marked():
    tree = build_tree([
        _row("root", utility=0.2, status="current"),
        _row("child", parent="root", utility=0.6),
        _row("grandchild", parent="child", utility=0.4),
        _row("great", parent="grandchild", utility=0.9),
    ])
    assert tree["bestPath"] == ["great", "grandchild", "child", "root"]
    assert tree["dips"] == ["grandchild"]


def test_an_unmeasured_node_reads_null_not_zero():
    tree = build_tree([_row("root", utility=0.2, status="current"), _row("c", parent="root")])
    node = next(item for item in tree["nodes"] if item["id"] == "c")
    assert node["utility"] is None
    assert node["measured"] is False


def test_a_parent_outside_the_window_does_not_invent_a_node():
    tree = build_tree([_row("orphan", parent="absent", utility=0.3)])
    assert tree["total"] == 1
    assert tree["edges"] == []
    assert tree["roots"] == ["orphan"]
    assert tree["nodes"][0]["parentStateId"] is None


def test_an_empty_archive_is_an_empty_tree():
    tree = build_tree([])
    assert tree["nodes"] == []
    assert tree["bestStateId"] is None
    assert tree["maxDepth"] == 0
