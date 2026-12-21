"""Deterministic statistical analysis for MEAL project data.

All calculations are reproducible Python/numpy work. Missing
values remain missing and are never converted to zero. Indicator progress is
normalised against the baseline-to-target span and reports, which may move in
either direction. Correlations are reported as associations with an explicit
causation caveat.
"""

from __future__ import annotations

import math
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np


def _num(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _round(value: Optional[float], digits: int = 2) -> Optional[float]:
    if value is None or not math.isfinite(value):
        return None
    return round(float(value), digits)


def _iso(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def _date_value(value: Any) -> Optional[date]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _assess_indicator(row: Dict[str, Any]) -> Dict[str, Any]:
    baseline = _num(row.get("baseline"))
    target = _num(row.get("target"))
    current = _num(row.get("current_value"))
    missing: List[str] = []
    if baseline is None:
        missing.append("baseline")
    if target is None:
        missing.append("target")
    if current is None:
        missing.append("current_value")

    progress_pct: Optional[float] = None
    status = "not_assessable"
    direction: Optional[str] = None
    gap_to_target: Optional[float] = None
    if baseline is not None and target is not None:
        span = target - baseline
        direction = "increase" if span > 0 else "decrease" if span < 0 else "stable"
        if current is not None:
            gap_to_target = _round(target - current)
            if abs(span) < 1e-12:
                if abs(current - target) < 1e-9:
                    progress_pct = 100.0
                    status = "achieved"
                else:
                    status = "not_assessable"
            else:
                ratio = (current - baseline) / span
                progress_pct = _round(ratio * 100, 1)
                if ratio >= 1:
                    status = "achieved"
                elif ratio >= 0.6:
                    status = "on_track"
                elif ratio >= 0.3:
                    status = "at_risk"
                else:
                    status = "off_track"
        else:
            status = "not_measured"
    elif current is None:
        status = "not_measured"

    return {
        "id": row.get("id"),
        "title": row.get("title"),
        "unit": row.get("unit"),
        "baseline": _round(baseline),
        "target": _round(target),
        "current_value": _round(current),
        "last_measured_on": _iso(row.get("last_measured_on")),
        "frequency": row.get("frequency"),
        "source_status": row.get("status"),
        "missing_fields": missing,
        "progress_pct": progress_pct,
        "gap_to_target": gap_to_target,
        "direction": direction,
        "status": status,
    }


def _analyze_indicators(indicators: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    assessed = [_assess_indicator(row) for row in indicators]
    measured = [item for item in assessed if item["progress_pct"] is not None]
    status_counts = {
        "achieved": 0,
        "on_track": 0,
        "at_risk": 0,
        "off_track": 0,
        "not_measured": 0,
        "not_assessable": 0,
    }
    for item in assessed:
        status_counts[item["status"]] = status_counts.get(item["status"], 0) + 1
    average_progress = (
        _round(sum(item["progress_pct"] for item in measured) / len(measured), 1)
        if measured
        else None
    )
    summary = {
        "indicator_count": len(assessed),
        "measurable_count": len(measured),
        "average_progress_pct": average_progress,
        "status_counts": status_counts,
        "missing_current_values": sum(
            1 for item in assessed if item["current_value"] is None
        ),
        "missing_baseline_values": sum(
            1 for item in assessed if item["baseline"] is None
        ),
        "missing_target_values": sum(
            1 for item in assessed if item["target"] is None
        ),
    }
    return assessed, summary


def _analyze_series(points: List[Dict[str, Any]], warnings: List[str]) -> List[Dict[str, Any]]:
    grouped: Dict[Tuple[str, str], Dict[str, Any]] = {}
    missing_points = 0
    for row in points:
        metric = str(row.get("metric") or "").strip()
        if not metric:
            continue
        point_date = _date_value(row.get("date"))
        if point_date is None:
            continue
        group = str(row.get("group") or "All")
        key = (metric, group)
        bucket = grouped.setdefault(
            key,
            {
                "metric": metric,
                "group": group,
                "unit": row.get("unit"),
                "points": [],
                "missing_count": 0,
            },
        )
        if not bucket.get("unit") and row.get("unit"):
            bucket["unit"] = row.get("unit")
        value = _num(row.get("value"))
        if value is None:
            bucket["missing_count"] += 1
            missing_points += 1
            continue
        bucket["points"].append({"date": point_date, "value": value})

    analyzed: List[Dict[str, Any]] = []
    for bucket in grouped.values():
        measured = sorted(bucket["points"], key=lambda item: item["date"])
        values = [item["value"] for item in measured]
        entry: Dict[str, Any] = {
            "metric": bucket["metric"],
            "group": bucket["group"],
            "unit": bucket.get("unit"),
            "measured_points": len(measured),
            "missing_count": bucket["missing_count"],
            "points": [
                {"date": item["date"].isoformat(), "value": _round(item["value"], 4)}
                for item in measured
            ],
            "first_date": measured[0]["date"].isoformat() if measured else None,
            "last_date": measured[-1]["date"].isoformat() if measured else None,
            "first_value": _round(values[0]) if values else None,
            "last_value": _round(values[-1]) if values else None,
            "change": _round(values[-1] - values[0]) if len(values) >= 2 else None,
            "change_pct": (
                _round((values[-1] - values[0]) / abs(values[0]) * 100, 1)
                if len(values) >= 2 and abs(values[0]) > 1e-9
                else None
            ),
            "mean": _round(float(np.mean(values))) if values else None,
            "median": _round(float(np.median(values))) if values else None,
            "min": _round(float(np.min(values))) if values else None,
            "max": _round(float(np.max(values))) if values else None,
            "std": (
                _round(float(np.std(values, ddof=1)), 3)
                if len(values) >= 2
                else None
            ),
            "slope_per_day": None,
            "trend_direction": "insufficient_data",
            "r_squared": None,
        }
        if len(measured) >= 2:
            days = np.array(
                [(item["date"] - measured[0]["date"]).days for item in measured],
                dtype=float,
            )
            y_values = np.array(values, dtype=float)
            if len(measured) >= 3 and np.var(days) > 0 and np.var(y_values) > 0:
                coefficients = np.polyfit(days, y_values, 1)
                slope = float(coefficients[0])
                predicted = np.polyval(coefficients, days)
                residual_sum = float(np.sum((y_values - predicted) ** 2))
                total_sum = float(np.sum((y_values - np.mean(y_values)) ** 2))
                r_squared = 1.0 - residual_sum / total_sum if total_sum > 0 else 0.0
                entry["slope_per_day"] = _round(slope, 6)
                entry["r_squared"] = _round(max(0.0, min(1.0, r_squared)), 4)
            elif np.var(days) > 0:
                slope = float(np.polyfit(days, y_values, 1)[0])
                entry["slope_per_day"] = _round(slope, 6)
            else:
                slope = 0.0
            total_days = max(float(days[-1]), 1.0)
            projected_change = slope * total_days
            scale = max(abs(float(np.mean(y_values))), 1.0)
            if abs(projected_change) / scale < 0.01:
                entry["trend_direction"] = "stable"
            elif slope > 0:
                entry["trend_direction"] = "increasing"
            else:
                entry["trend_direction"] = "declining"
        elif len(measured) == 1:
            entry["trend_direction"] = "single_point"
        analyzed.append(entry)

    if missing_points:
        warnings.append(
            f"{missing_points} time-series record(s) had a missing value; "
            "missing values were skipped and not treated as zero."
        )
    analyzed.sort(key=lambda item: (item["metric"].lower(), item["group"].lower()))
    return analyzed


def _sample_points(
    values_a: np.ndarray,
    values_b: np.ndarray,
    *,
    limit: int,
) -> List[Dict[str, float]]:
    count = int(len(values_a))
    if count <= limit:
        indexes = range(count)
    else:
        # Preserve the first and last points while evenly sampling the rest.
        indexes = sorted(
            {
                round(index * (count - 1) / (limit - 1))
                for index in range(limit)
            }
        )
    return [
        {
            "x": _round(float(values_a[index]), 4),
            "y": _round(float(values_b[index]), 4),
        }
        for index in indexes
    ]


def _analyze_correlations(
    observations: List[Dict[str, Any]],
    warnings: List[str],
) -> Tuple[List[Dict[str, Any]], List[str]]:
    rows: List[Dict[str, float]] = []
    columns: List[str] = []
    seen = set()
    for observation in observations:
        values = observation.get("values") or {}
        if not isinstance(values, dict):
            continue
        row: Dict[str, float] = {}
        for key, value in values.items():
            if not isinstance(key, str) or not key.strip():
                continue
            column = key.strip()
            if column not in seen and len(seen) < 50:
                seen.add(column)
                columns.append(column)
            number = _num(value)
            if number is not None:
                row[column] = number
        if row:
            rows.append(row)
    if len(columns) < 2 or len(rows) < 3:
        return [], columns

    correlations: List[Dict[str, Any]] = []
    for index, metric_a in enumerate(columns):
        if not any(metric_a in row for row in rows):
            continue
        for metric_b in columns[index + 1 :]:
            if not any(metric_b in row for row in rows):
                continue
            paired = [
                (row[metric_a], row[metric_b])
                for row in rows
                if metric_a in row and metric_b in row
            ]
            if len(paired) < 3:
                continue
            values_a = np.array([pair[0] for pair in paired], dtype=float)
            values_b = np.array([pair[1] for pair in paired], dtype=float)
            if np.std(values_a) == 0 or np.std(values_b) == 0:
                continue
            r_value = float(np.corrcoef(values_a, values_b)[0, 1])
            if not math.isfinite(r_value):
                continue
            absolute = abs(r_value)
            strength = (
                "strong"
                if absolute >= 0.7
                else "moderate"
                if absolute >= 0.4
                else "weak"
            )
            correlations.append(
                {
                    "metric_a": metric_a,
                    "metric_b": metric_b,
                    "r": _round(r_value, 3),
                    "n": int(len(paired)),
                    "strength": strength,
                    "direction": "positive" if r_value >= 0 else "negative",
                    "caveat": "Correlation describes association and does not establish causation.",
                    "points": _sample_points(values_a, values_b, limit=200),
                }
            )
    correlations.sort(key=lambda item: abs(item["r"] or 0), reverse=True)
    if correlations:
        warnings.append(
            "Correlation results describe association only and do not establish causation."
        )
    return correlations, columns


def _count_values(rows: List[Dict[str, Any]], key: str, fallback: str = "unknown") -> List[Dict[str, Any]]:
    counts: Dict[str, int] = {}
    for row in rows:
        raw = row.get(key) or row.get("status") or fallback
        label = str(raw).strip().lower().replace(" ", "_") or fallback
        counts[label] = counts.get(label, 0) + 1
    return [
        {"category": category, "count": count}
        for category, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    ]


def _analyze_submissions(submissions: List[Dict[str, Any]]) -> Dict[str, Any]:
    quality = _count_values(submissions, "quality_status")
    statuses = _count_values(submissions, "status")
    total = len(submissions)
    accepted = sum(
        item["count"]
        for item in quality
        if item["category"] in {"accepted", "approved", "reviewed"}
    )
    return {
        "total": total,
        "quality_counts": quality,
        "status_counts": statuses,
        "accepted_or_reviewed_rate_pct": (
            _round(accepted / total * 100, 1) if total else None
        ),
    }


def _analyze_actions(actions: List[Dict[str, Any]]) -> Dict[str, Any]:
    statuses = _count_values(actions, "status")
    total = len(actions)
    completed = sum(
        item["count"] for item in statuses if item["category"] == "completed"
    )
    open_actions = sum(
        item["count"]
        for item in statuses
        if item["category"] in {"open", "in_progress", "blocked"}
    )
    today = date.today()
    overdue = 0
    for row in actions:
        due = _date_value(row.get("due_date"))
        status = str(row.get("status") or "").lower()
        if due is not None and due < today and status not in {"completed", "archived"}:
            overdue += 1
    return {
        "total": total,
        "status_counts": statuses,
        "completed_count": completed,
        "open_count": open_actions,
        "overdue_count": overdue,
        "completion_rate_pct": _round(completed / total * 100, 1) if total else None,
    }


def _analyze_disaggregations(
    cells: List[Dict[str, Any]],
    threshold: int,
    warnings: List[str],
) -> Tuple[List[Dict[str, Any]], int]:
    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for cell in cells:
        dimension = str(cell.get("dimension") or "").strip()
        category = str(cell.get("category") or "").strip()
        count = cell.get("count")
        if not dimension or not category or not isinstance(count, int) or count < 0:
            continue
        grouped.setdefault(dimension, []).append(cell)

    output: List[Dict[str, Any]] = []
    suppressed = 0
    for dimension in sorted(grouped):
        for cell in sorted(grouped[dimension], key=lambda item: str(item.get("category"))):
            count = int(cell["count"])
            if count < threshold:
                suppressed += 1
                continue
            denominator = cell.get("denominator")
            denominator = int(denominator) if isinstance(denominator, int) else None
            share = None
            if denominator is not None and denominator >= threshold and denominator > 0:
                share = _round(min(count, denominator) / denominator * 100, 1)
            output.append(
                {
                    "dimension": dimension,
                    "category": str(cell.get("category")).strip(),
                    "count": count,
                    "denominator": denominator if share is not None else None,
                    "share_pct": share,
                }
            )
    if suppressed:
        warnings.append(
            f"{suppressed} disaggregation cell(s) below the small-cell threshold of "
            f"{threshold} were suppressed and omitted from charts and output."
        )
    return output, suppressed


def _build_insights(
    indicators: List[Dict[str, Any]],
    indicator_summary: Dict[str, Any],
    series: List[Dict[str, Any]],
    correlations: List[Dict[str, Any]],
    submissions: Dict[str, Any],
    actions: Dict[str, Any],
) -> List[Dict[str, str]]:
    insights: List[Dict[str, str]] = []
    total_indicators = indicator_summary["indicator_count"]
    if total_indicators:
        insights.append(
            {
                "kind": "observation",
                "text": (
                    f"{indicator_summary['measurable_count']} of {total_indicators} "
                    "indicator(s) have baseline, target, and current values for "
                    "progress calculation."
                ),
            }
        )
        if indicator_summary["missing_current_values"]:
            insights.append(
                {
                    "kind": "observation",
                    "text": (
                        f"{indicator_summary['missing_current_values']} indicator(s) "
                        "have no current value; missing measurements are not treated as zero."
                    ),
                }
            )
        if indicator_summary["average_progress_pct"] is not None:
            insights.append(
                {
                    "kind": "observation",
                    "text": (
                        "Average progress across measurable indicators is "
                        f"{indicator_summary['average_progress_pct']}% of the "
                        "baseline-to-target span."
                    ),
                }
            )
        below_target = indicator_summary["status_counts"].get(
            "at_risk", 0
        ) + indicator_summary["status_counts"].get("off_track", 0)
        if below_target:
            insights.append(
                {
                    "kind": "interpretation",
                    "text": (
                        f"{below_target} indicator(s) are below 60% of the "
                        "baseline-to-target span. Review delivery constraints and "
                        "data quality before drawing conclusions."
                    ),
                }
            )
        achieved = indicator_summary["status_counts"].get("achieved", 0)
        if achieved:
            insights.append(
                {
                    "kind": "observation",
                    "text": f"{achieved} indicator(s) have reached or exceeded their target.",
                }
            )

    for item in series[:12]:
        if item["measured_points"] >= 2 and item["change"] is not None:
            change_text = f"{item['change']:+.2f}"
            if item["change_pct"] is not None:
                change_text += f" ({item['change_pct']:+.1f}%)"
            label = item["metric"] if item["group"] == "All" else f"{item['metric']} — {item['group']}"
            insights.append(
                {
                    "kind": "observation",
                    "text": (
                        f"{label} moved from {item['first_value']} to "
                        f"{item['last_value']} ({change_text}) between "
                        f"{item['first_date']} and {item['last_date']}; trend is "
                        f"{item['trend_direction'].replace('_', ' ')}."
                    ),
                }
            )

    strong_correlations = [
        item for item in correlations if item["strength"] in {"strong", "moderate"}
    ][:5]
    for item in strong_correlations:
        insights.append(
            {
                "kind": "observation",
                "text": (
                    f"{item['metric_a']} and {item['metric_b']} show a "
                    f"{item['strength']} {item['direction']} correlation "
                    f"(r={item['r']}, n={item['n']})."
                ),
            }
        )
        insights.append(
            {
                "kind": "interpretation",
                "text": (
                    f"The relationship between {item['metric_a']} and "
                    f"{item['metric_b']} is an association, not evidence of causation."
                ),
            }
        )

    if submissions["total"]:
        rate = submissions["accepted_or_reviewed_rate_pct"]
        if rate is not None:
            insights.append(
                {
                    "kind": "observation",
                    "text": (
                        f"{submissions['total']} submission(s) are recorded; "
                        f"{rate}% have an accepted, reviewed, or approved quality status."
                    ),
                }
            )
    if actions["total"]:
        rate = actions["completion_rate_pct"]
        insights.append(
            {
                "kind": "observation",
                "text": (
                    f"{actions['completed_count']} of {actions['total']} action(s) "
                    f"are completed ({rate}%); {actions['overdue_count']} open action(s) "
                    "are past due."
                ),
            }
        )
        if actions["overdue_count"]:
            insights.append(
                {
                    "kind": "interpretation",
                    "text": (
                        "Overdue follow-up actions may need reprioritisation; verify "
                        "ownership and due dates before the next review."
                    ),
                }
            )
    return insights[:30]


def analyze_statistical(
    *,
    indicators: List[Dict[str, Any]],
    series: List[Dict[str, Any]],
    observations: List[Dict[str, Any]],
    submissions: List[Dict[str, Any]],
    actions: List[Dict[str, Any]],
    disaggregations: List[Dict[str, Any]],
    small_cell_threshold: int = 5,
) -> Dict[str, Any]:
    warnings: List[str] = []
    indicator_rows, indicator_summary = _analyze_indicators(indicators)
    series_rows = _analyze_series(series, warnings)
    correlations, correlation_columns = _analyze_correlations(observations, warnings)
    submission_summary = _analyze_submissions(submissions)
    action_summary = _analyze_actions(actions)
    disaggregation_rows, suppressed = _analyze_disaggregations(
        disaggregations, small_cell_threshold, warnings
    )

    if indicator_summary["missing_current_values"]:
        warnings.append(
            f"{indicator_summary['missing_current_values']} indicator(s) are missing "
            "current values; missing values are not treated as zero."
        )
    if not any(
        [
            indicators,
            series,
            observations,
            submissions,
            actions,
            disaggregations,
        ]
    ):
        warnings.append("No statistical records were supplied for this project.")

    insights = _build_insights(
        indicator_rows,
        indicator_summary,
        series_rows,
        correlations,
        submission_summary,
        action_summary,
    )

    summary = {
        **indicator_summary,
        "series_group_count": len(series_rows),
        "correlation_count": len(correlations),
        "submission_count": submission_summary["total"],
        "submission_accepted_or_reviewed_rate_pct": submission_summary[
            "accepted_or_reviewed_rate_pct"
        ],
        "action_count": action_summary["total"],
        "action_completion_rate_pct": action_summary["completion_rate_pct"],
        "action_overdue_count": action_summary["overdue_count"],
        "disaggregation_cells": len(disaggregation_rows),
        "disaggregation_cells_suppressed": suppressed,
    }

    return {
        "summary": summary,
        "indicators": indicator_rows,
        "series": series_rows,
        "correlations": correlations,
        "correlation_columns": correlation_columns,
        "submission_quality": submission_summary,
        "action_status": action_summary,
        "disaggregation": disaggregation_rows,
        "warnings": warnings,
        "insights": insights,
    }
