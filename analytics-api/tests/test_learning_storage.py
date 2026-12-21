from __future__ import annotations

from app.learning import build_learning_memory
from app.storage import AnalysisStore


def _full_result(progress: float, action_rate: float, series_value: float, themes):
    return {
        "statistical": {
            "summary": {
                "average_progress_pct": progress,
                "action_completion_rate_pct": action_rate,
            },
            "indicators": [
                {
                    "id": "i1",
                    "title": "Water access",
                    "progress_pct": progress,
                    "unit": "%",
                }
            ],
            "series": [
                {
                    "metric": "Attendance",
                    "group": "All",
                    "last_value": series_value,
                    "unit": "people",
                }
            ],
        },
        "qualitative": {
            "summary": {
                "record_count": len(themes),
                "theme_count": len(themes),
            },
            "themes": [
                {
                    "name": name,
                    "record_count": count,
                    "origin": "deterministic",
                }
                for name, count in themes
            ],
        },
    }


def test_learning_memory_tracks_changes_recurring_and_new_themes():
    first = _full_result(40.0, 50.0, 10.0, [("Access", 2), ("Water quality", 1)])
    baseline = build_learning_memory([], first)
    assert baseline["has_previous"] is False
    assert baseline["history_analyzed"] == 0
    assert baseline["changes"] == []
    assert baseline["new_themes"] == ["Access", "Water quality"]
    assert "Baseline analysis stored" in baseline["observations"][0]
    assert "No model training" in baseline["note"]

    second = _full_result(70.0, 75.0, 15.0, [("Access", 3), ("Training", 2)])
    learning = build_learning_memory([first], second)
    assert learning["has_previous"] is True
    assert learning["history_analyzed"] == 1
    changes = {item["metric"]: item for item in learning["changes"]}
    assert changes["mean_indicator_progress_pct"]["delta"] == 30.0
    assert changes["action_completion_rate_pct"]["delta"] == 25.0
    assert changes["theme_count"]["delta"] == 0.0
    assert learning["indicator_changes"][0]["delta_percentage_points"] == 30.0
    assert learning["series_changes"][0]["delta"] == 5.0
    assert [item["name"] for item in learning["recurring_themes"]] == ["Access"]
    assert learning["new_themes"] == ["Training"]
    assert learning["dropped_themes"] == ["Water quality"]
    assert any("increased by 30.0 percentage points" in item for item in learning["observations"])
    assert any("Largest indicator movement" in item for item in learning["observations"])


def test_partial_analysis_memory_does_not_falsely_drop_themes():
    full = _full_result(40.0, 50.0, 10.0, [("Access", 2), ("Water quality", 1)])
    stats_only = {
        "statistical": {
            "summary": {
                "average_progress_pct": 55.0,
                "action_completion_rate_pct": 60.0,
            },
            "indicators": [
                {"id": "i1", "title": "Water access", "progress_pct": 55.0, "unit": "%"}
            ],
            "series": [],
        }
    }
    learning = build_learning_memory([full], stats_only)
    assert learning["has_previous"] is True
    assert learning["dropped_themes"] == []
    assert learning["new_themes"] == []
    assert learning["recurring_themes"] == []
    assert all("theme_count" not in item["metric"] for item in learning["changes"])
    assert any("Largest indicator movement" in item for item in learning["observations"])


def test_learning_memory_without_compatible_prior_section_is_baseline():
    qual_only_prior = {
        "qualitative": {
            "summary": {"record_count": 1, "theme_count": 1},
            "themes": [{"name": "Access", "record_count": 1}],
        }
    }
    stats_only_current = {
        "statistical": {
            "summary": {"average_progress_pct": 55.0},
            "indicators": [],
            "series": [],
        }
    }
    learning = build_learning_memory([qual_only_prior], stats_only_current)
    assert learning["has_previous"] is False
    assert learning["history_analyzed"] == 1
    assert learning["new_themes"] == []


def _stored_result(analysis_id: str, org: str, project: str, created_at: str, summary=None):
    return {
        "analysis_id": analysis_id,
        "organization_id": org,
        "project_id": project,
        "generated_at": created_at,
        "project": {"name": "Clean Water"},
        "mode": "full",
        "ai_used": False,
        "snapshot_summary": summary or {"chart_count": 1},
        "result_marker": analysis_id,
    }


def test_store_is_scoped_prunes_and_deletes():
    store = AnalysisStore(":memory:")
    try:
        for index in range(3):
            store.save(
                _stored_result(
                    f"a{index}",
                    "org1",
                    "p1",
                    f"2026-01-0{index + 1}T00:00:00Z",
                    {"chart_count": index + 1},
                ),
                max_snapshots_per_project=2,
            )
        store.save(
            _stored_result("other-org", "org2", "p1", "2026-01-09T00:00:00Z"),
            max_snapshots_per_project=2,
        )

        listed = store.list_analyses("org1", "p1")
        assert [item["id"] for item in listed] == ["a2", "a1"]
        assert listed[0]["summary"] == {"chart_count": 3}
        assert store.get_analysis("org1", "p1", "a0") is None
        assert store.get_analysis("org1", "p1", "a2")["result"]["result_marker"] == "a2"
        assert store.get_analysis("org2", "p1", "a2") is None
        assert store.get_analysis("org1", "p2", "a2") is None
        assert store.get_analysis("org2", "p1", "other-org") is not None

        recent = store.get_recent_results("org1", "p1", limit=10)
        assert [item["result_marker"] for item in recent] == ["a2", "a1"]

        assert store.delete_analysis("org2", "p1", "a2") is False
        assert store.delete_analysis("org1", "p1", "a2") is True
        assert [item["id"] for item in store.list_analyses("org1", "p1")] == ["a1"]
        assert store.delete_project_analyses("org1", "p1") == 1
        assert store.list_analyses("org1", "p1") == []
        assert store.list_analyses("org2", "p1")[0]["id"] == "other-org"
    finally:
        store.close()


def test_store_pagination():
    store = AnalysisStore(":memory:")
    try:
        for index in range(5):
            store.save(
                _stored_result(
                    f"a{index}",
                    "org1",
                    "p1",
                    f"2026-01-0{index + 1}T00:00:00Z",
                ),
                max_snapshots_per_project=10,
            )
        page = store.list_analyses("org1", "p1", limit=2, offset=2)
        assert [item["id"] for item in page] == ["a2", "a1"]
    finally:
        store.close()
