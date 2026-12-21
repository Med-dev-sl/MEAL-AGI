from __future__ import annotations

from datetime import date

from app.stats import analyze_statistical, _assess_indicator


def test_indicator_progress_handles_both_directions_and_missing_values():
    indicators = [
        {"id": "up", "title": "Access", "baseline": 0, "target": 100, "current_value": 120},
        {"id": "down", "title": "Stunting", "baseline": 100, "target": 0, "current_value": 40},
        {"id": "risk", "title": "Risk", "baseline": 0, "target": 100, "current_value": 30},
        {"id": "off", "title": "Off", "baseline": 0, "target": 100, "current_value": 10},
        {"id": "missing", "title": "Missing", "baseline": 0, "target": 10, "current_value": None},
        {"id": "unassessable", "title": "No baseline", "baseline": None, "target": 10, "current_value": 5},
    ]
    result = analyze_statistical(
        indicators=indicators,
        series=[],
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
        small_cell_threshold=5,
    )
    by_id = {item["id"]: item for item in result["indicators"]}
    assert by_id["up"]["status"] == "achieved"
    assert by_id["up"]["progress_pct"] == 120.0
    assert by_id["up"]["direction"] == "increase"
    assert by_id["down"]["status"] == "on_track"
    assert by_id["down"]["progress_pct"] == 60.0
    assert by_id["down"]["direction"] == "decrease"
    assert by_id["down"]["gap_to_target"] == -40.0
    assert by_id["risk"]["status"] == "at_risk"
    assert by_id["off"]["status"] == "off_track"
    assert by_id["missing"]["status"] == "not_measured"
    assert by_id["missing"]["progress_pct"] is None
    assert by_id["missing"]["missing_fields"] == ["current_value"]
    assert by_id["unassessable"]["status"] == "not_assessable"
    assert by_id["unassessable"]["missing_fields"] == ["baseline"]

    summary = result["summary"]
    assert summary["indicator_count"] == 6
    assert summary["measurable_count"] == 4
    assert summary["average_progress_pct"] == 55.0
    assert summary["status_counts"] == {
        "achieved": 1,
        "on_track": 1,
        "at_risk": 1,
        "off_track": 1,
        "not_measured": 1,
        "not_assessable": 1,
    }
    assert summary["missing_current_values"] == 1
    assert summary["missing_baseline_values"] == 1
    assert any("missing current values" in item for item in result["warnings"])


def test_indicator_equal_baseline_and_target_is_not_assessable_unless_equal():
    equal = _assess_indicator({"baseline": 5, "target": 5, "current_value": 5})
    assert equal["progress_pct"] == 100.0
    assert equal["status"] == "achieved"
    different = _assess_indicator({"baseline": 5, "target": 5, "current_value": 6})
    assert different["status"] == "not_assessable"
    assert different["progress_pct"] is None


def test_series_trend_skips_missing_values_and_single_points():
    series = [
        {
            "metric": "Attendance",
            "group": "All",
            "unit": "people",
            "date": date(2026, 1, 1),
            "value": 10,
        },
        {"metric": "Attendance", "group": "All", "date": date(2026, 1, 31), "value": 20},
        {"metric": "Attendance", "group": "All", "date": date(2026, 3, 2), "value": 30},
        {"metric": "Attendance", "group": "All", "date": date(2026, 4, 1), "value": None},
        {"metric": "Coverage", "group": "North", "date": date(2026, 1, 1), "value": 50},
    ]
    result = analyze_statistical(
        indicators=[],
        series=series,
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
        small_cell_threshold=5,
    )
    attendance = next(item for item in result["series"] if item["metric"] == "Attendance")
    assert attendance["measured_points"] == 3
    assert attendance["missing_count"] == 1
    assert attendance["first_value"] == 10.0
    assert attendance["last_value"] == 30.0
    assert attendance["change"] == 20.0
    assert attendance["change_pct"] == 200.0
    assert attendance["trend_direction"] == "increasing"
    assert attendance["slope_per_day"] > 0
    assert attendance["r_squared"] == 1.0
    coverage = next(item for item in result["series"] if item["metric"] == "Coverage")
    assert coverage["trend_direction"] == "single_point"
    assert coverage["change"] is None
    assert any("missing value" in item for item in result["warnings"])


def test_correlations_are_association_only_and_include_bounded_points():
    observations = [
        {"values": {"A": 1, "B": 2, "C": 5}},
        {"values": {"A": 2, "B": 4, "C": 5}},
        {"values": {"A": 3, "B": 6, "C": 5}},
        {"values": {"A": 4, "B": 8, "C": 5}},
    ]
    result = analyze_statistical(
        indicators=[],
        series=[],
        observations=observations,
        submissions=[],
        actions=[],
        disaggregations=[],
        small_cell_threshold=5,
    )
    assert result["correlation_columns"] == ["A", "B", "C"]
    assert len(result["correlations"]) == 1
    correlation = result["correlations"][0]
    assert correlation["metric_a"] == "A"
    assert correlation["metric_b"] == "B"
    assert correlation["r"] == 1.0
    assert correlation["n"] == 4
    assert correlation["strength"] == "strong"
    assert correlation["direction"] == "positive"
    assert "does not establish causation" in correlation["caveat"]
    assert len(correlation["points"]) == 4
    assert any("causation" in item for item in result["warnings"])


def test_small_cell_suppression_omits_low_counts_and_low_denominators():
    cells = [
        {"dimension": "sex", "category": "female", "count": 6, "denominator": 12},
        {"dimension": "sex", "category": "male", "count": 2, "denominator": 12},
        {"dimension": "age", "category": "youth", "count": 7, "denominator": 4},
        {"dimension": "age", "category": "adult", "count": 0, "denominator": 30},
    ]
    result = analyze_statistical(
        indicators=[],
        series=[],
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=cells,
        small_cell_threshold=5,
    )
    rows = {(item["dimension"], item["category"]): item for item in result["disaggregation"]}
    assert set(rows) == {("sex", "female"), ("age", "youth")}
    assert rows[("sex", "female")]["share_pct"] == 50.0
    assert rows[("age", "youth")]["share_pct"] is None
    assert rows[("age", "youth")]["denominator"] is None
    assert result["summary"]["disaggregation_cells_suppressed"] == 2
    assert any("small-cell threshold" in item for item in result["warnings"])


def test_submissions_and_actions_summary():
    result = analyze_statistical(
        indicators=[],
        series=[],
        observations=[],
        submissions=[
            {"status": "approved", "quality_status": "accepted"},
            {"status": "submitted", "quality_status": "submitted"},
            {"status": "submitted", "quality_status": "needs_review"},
            {"status": "returned", "quality_status": "rejected"},
        ],
        actions=[
            {"status": "completed", "due_date": date(2020, 1, 1)},
            {"status": "open", "due_date": date(2020, 1, 1)},
            {"status": "in_progress", "due_date": date(2099, 1, 1)},
            {"status": "blocked", "due_date": None},
            {"status": "archived", "due_date": date(2020, 1, 1)},
        ],
        disaggregations=[],
        small_cell_threshold=5,
    )
    submissions = result["submission_quality"]
    assert submissions["total"] == 4
    assert submissions["accepted_or_reviewed_rate_pct"] == 25.0
    actions = result["action_status"]
    assert actions["total"] == 5
    assert actions["completed_count"] == 1
    assert actions["open_count"] == 3
    assert actions["overdue_count"] == 1
    assert actions["completion_rate_pct"] == 20.0


def test_empty_statistical_input_warns_instead_of_inventing_zeroes():
    result = analyze_statistical(
        indicators=[],
        series=[],
        observations=[],
        submissions=[],
        actions=[],
        disaggregations=[],
    )
    assert result["summary"]["average_progress_pct"] is None
    assert result["summary"]["action_completion_rate_pct"] is None
    assert any("No statistical records" in item for item in result["warnings"])
